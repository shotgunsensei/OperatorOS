'use client';

import type { GameState, Shot, ShotEvents } from './ninja-pool-hall/types';
import type { ToolModuleCatalogResponse } from '@operatoros/sdk';
import { getModuleByHost } from '../../../../packages/modules/registry.js';

const API_BASE = '/api';

const ACTIVE_TENANT_KEY = 'activeTenantId';

function dataFabricApiBase(tenantId: string): string {
  const module = typeof window === 'undefined' ? undefined : getModuleByHost(window.location.hostname);
  const tenantPath = `/tenants/${encodeURIComponent(tenantId)}`;
  return module && module.category !== 'platform'
    ? `${tenantPath}/modules/${encodeURIComponent(module.id)}/data-fabric`
    : `${tenantPath}/data-fabric`;
}

export function getActiveTenantId(): string | null {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem(ACTIVE_TENANT_KEY);
}

export function setActiveTenantId(tenantId: string | null) {
  if (typeof window === 'undefined') return;
  if (tenantId) localStorage.setItem(ACTIVE_TENANT_KEY, tenantId);
  else localStorage.removeItem(ACTIVE_TENANT_KEY);
}

async function apiFetch(path: string, options: RequestInit = {}) {
  const tenantId = getActiveTenantId();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string> || {}),
  };
  if (tenantId && !headers['X-Tenant-Id']) headers['X-Tenant-Id'] = tenantId;

  const res = await fetch(`${API_BASE}${path}`, { ...options, headers, credentials: 'include' });
  const data = await res.json();
  if (!res.ok) throw {
    status: res.status,
    ...data,
    requestId: data?.requestId ?? res.headers.get('x-request-id') ?? null,
  };
  return data;
}

async function apiDownload(path: string, options: RequestInit = {}): Promise<Blob> {
  const tenantId = getActiveTenantId();
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string> || {}),
  };
  if (tenantId) headers['X-Tenant-Id'] = tenantId;
  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
    credentials: 'include',
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({ error: 'Download failed' }));
    throw { status: res.status, ...data };
  }
  return res.blob();
}

export const toolModulesApi = {
  catalog: (tenantId: string, signal?: AbortSignal): Promise<ToolModuleCatalogResponse> =>
    apiFetch('/tools/catalog', { cache: 'no-store', signal, headers: { 'X-Tenant-Id': tenantId } }),
  officeexitDeliveryReadiness: (tenantId: string, signal?: AbortSignal): Promise<{
    tenantId:string;checkedAt:string;orders:{purchaseId:string;revision:number;purchaseState:'pending'|'paid'|'refunded'|'disputed'|'cancelled';mode:'test'|'live';policyReviewRequired:boolean;purchaseUpdatedAt:string;deliveryState:'not_expected'|'missing'|'revision_unverified'|'pending'|'leased'|'delivered'|'dead';deliveryAttempts:number|null;deliveryUpdatedAt:string|null}[];
    configuration:{checkoutConfigured:boolean;linkingConfigured:boolean;deliveryConfigured:boolean;artifactConfigured:boolean};
  }> => apiFetch('/tools/officeexit/delivery-readiness',{cache:'no-store',signal,headers:{'X-Tenant-Id':tenantId}}),
  officeexitLinkConfiguration: (tenantId: string, signal?: AbortSignal): Promise<{ enabled: boolean; tenantId: string; officeexitOrigin?: string }> =>
    apiFetch('/tools/officeexit/link-configuration', { cache: 'no-store', signal, headers: { 'X-Tenant-Id': tenantId } }),
  resolveOfficeexitLink: (tenantId: string, requestId: string, signal?: AbortSignal): Promise<{
    requestId: string; tenantId: string; tenantName: string; officeexitOrganizationId: string;
    officeexitUserId: string; officeexitOrganizationName: string; expiresAt: string;
  }> => apiFetch('/tools/officeexit/link-requests/resolve', { method: 'POST', cache: 'no-store', signal,
    headers: { 'X-Tenant-Id': tenantId }, body: JSON.stringify({ requestId }) }),
  approveOfficeexitLink: (tenantId: string, requestId: string, signal?: AbortSignal): Promise<{ redirectUrl: string }> =>
    apiFetch('/tools/officeexit/link-requests/approve', { method: 'POST', cache: 'no-store', signal,
      headers: { 'X-Tenant-Id': tenantId }, body: JSON.stringify({ requestId }) }),
};

function accountChangeCode(value = '') {
  const code = value.trim();
  return /^\d{6}$/.test(code) ? { code } : code ? { recoveryCode: code } : {};
}

export interface AccountSession {
  id: string; deviceLabel: string; sessionType: 'platform' | 'module'; moduleSlug: string | null;
  firstSeenAt: string; lastSeenAt: string; expiresAt: string; current: boolean;
}
export const authApi = {
  sessions: (): Promise<{ sessions: AccountSession[] }> => apiFetch('/auth/sessions'),
  revokeSession: (id: string): Promise<{ revoked: boolean; currentSessionRevoked: boolean }> => apiFetch(`/auth/sessions/${encodeURIComponent(id)}/revoke`, { method: 'POST' }),
  register: (email: string, password: string, name: string) =>
    apiFetch('/auth/register', { method: 'POST', body: JSON.stringify({ email, password, name }) }),

  registerWithInvite: (token: string, password: string, name: string) =>
    apiFetch('/auth/register-with-invite', {
      method: 'POST',
      body: JSON.stringify({ token, password, name }),
    }),

  login: (email: string, password: string) =>
    apiFetch('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }),

  completeMfaLogin: (input: { code?: string; recoveryCode?: string }) =>
    apiFetch('/auth/login/mfa', { method: 'POST', body: JSON.stringify(input) }),

  logout: () => apiFetch('/auth/logout', { method: 'POST' }),

  logoutAll: () => apiFetch('/auth/logout-all', { method: 'POST' }),

  refresh: () => apiFetch('/auth/refresh', { method: 'POST' }),

  me: () => apiFetch('/auth/me'),

  forgotPassword: (email: string) =>
    apiFetch('/auth/forgot-password', { method: 'POST', body: JSON.stringify({ email }) }),

  resetPassword: (token: string, newPassword: string) =>
    apiFetch('/auth/reset-password', { method: 'POST', body: JSON.stringify({ token, newPassword }) }),

  requestEmailVerification: (email: string) =>
    apiFetch('/auth/email-verification/request', { method: 'POST', body: JSON.stringify({ email }) }),

  confirmEmailVerification: (token: string) =>
    apiFetch('/auth/email-verification/confirm', { method: 'POST', body: JSON.stringify({ token }) }),

  updateProfile: (data: { name?: string; avatarUrl?: string }) =>
    apiFetch('/auth/profile', { method: 'PUT', body: JSON.stringify(data) }),

  changePassword: (currentPassword: string, newPassword: string, securityCode?: string) =>
    apiFetch('/auth/change-password', { method: 'PUT', body: JSON.stringify({ currentPassword, newPassword, ...accountChangeCode(securityCode) }) }),

  changeEmail: (newEmail: string, password: string, securityCode?: string) =>
    apiFetch('/auth/change-email', { method: 'PUT', body: JSON.stringify({ newEmail, password, ...accountChangeCode(securityCode) }) }),

  requestDeletion: (password: string, securityCode?: string) =>
    apiFetch('/auth/request-deletion', { method: 'POST', body: JSON.stringify({ password, ...accountChangeCode(securityCode) }) }),

  mfaStatus: () => apiFetch('/auth/mfa/status'),

  beginMfaSetup: () => apiFetch('/auth/mfa/setup', { method: 'POST' }),

  verifyMfaSetup: (code: string) =>
    apiFetch('/auth/mfa/verify', { method: 'POST', body: JSON.stringify({ code }) }),

  disableMfa: (input: { password: string; code?: string; recoveryCode?: string }) =>
    apiFetch('/auth/mfa/disable', { method: 'POST', body: JSON.stringify(input) }),

  regenerateMfaRecoveryCodes: (input: { code?: string; recoveryCode?: string }) =>
    apiFetch('/auth/mfa/recovery-codes', { method: 'POST', body: JSON.stringify(input) }),
};

export const saasApi = {
  dashboard: () => apiFetch('/saas/dashboard'),
  plans: () => apiFetch('/saas/plans'),

  getWorkspaces: () => apiFetch('/saas/workspaces'),
  createWorkspace: (name: string, description?: string) =>
    apiFetch('/saas/workspaces', { method: 'POST', body: JSON.stringify({ name, description }) }),
  getWorkspace: (id: string) => apiFetch(`/saas/workspaces/${id}`),
  deleteWorkspace: (id: string) => apiFetch(`/saas/workspaces/${id}`, { method: 'DELETE' }),

  getProjects: (wsId: string) => apiFetch(`/saas/workspaces/${wsId}/projects`),
  createProject: (wsId: string, name: string, description?: string, color?: string) =>
    apiFetch(`/saas/workspaces/${wsId}/projects`, { method: 'POST', body: JSON.stringify({ name, description, color }) }),
  updateProject: (id: string, data: any) =>
    apiFetch(`/saas/projects/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteProject: (id: string) => apiFetch(`/saas/projects/${id}`, { method: 'DELETE' }),

  getTasks: (projectId: string) => apiFetch(`/saas/projects/${projectId}/tasks`),
  createTask: (projectId: string, data: any) =>
    apiFetch(`/saas/projects/${projectId}/tasks`, { method: 'POST', body: JSON.stringify(data) }),
  updateTask: (id: string, data: any) =>
    apiFetch(`/saas/tasks/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteTask: (id: string) => apiFetch(`/saas/tasks/${id}`, { method: 'DELETE' }),

  getNotes: (params?: { workspaceId?: string; projectId?: string }) => {
    const qs = new URLSearchParams();
    if (params?.workspaceId) qs.set('workspaceId', params.workspaceId);
    if (params?.projectId) qs.set('projectId', params.projectId);
    return apiFetch(`/saas/notes?${qs.toString()}`);
  },
  createNote: (data: any) =>
    apiFetch('/saas/notes', { method: 'POST', body: JSON.stringify(data) }),
  updateNote: (id: string, data: any) =>
    apiFetch(`/saas/notes/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteNote: (id: string) => apiFetch(`/saas/notes/${id}`, { method: 'DELETE' }),

  getActivity: (params?: { workspaceId?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.workspaceId) qs.set('workspaceId', params.workspaceId);
    if (params?.limit) qs.set('limit', String(params.limit));
    return apiFetch(`/saas/activity?${qs.toString()}`);
  },
};

export const billingApi = {
  v2LiveStatus: (tenantId: string) =>
    apiFetch('/billing/v2/live/status', { headers: { 'X-Tenant-Id': tenantId }, cache: 'no-store' }),
  v2LiveCheckout: (tenantId: string, plan: string, interval: 'month' | 'year', requestId: string) =>
    apiFetch('/billing/v2/live/checkout', { method: 'POST', headers: { 'X-Tenant-Id': tenantId }, body: JSON.stringify({ plan, interval, requestId }) }),
  v2LivePortal: (tenantId: string) =>
    apiFetch('/billing/v2/live/portal', { method: 'POST', headers: { 'X-Tenant-Id': tenantId } }),
  v2OwnerTestStatus: (tenantId: string) =>
    apiFetch('/billing/v2/owner-test/status',{headers:{'X-Tenant-Id':tenantId},cache:'no-store'}),
  v2OwnerTestCheckout: (tenantId:string,plan:string,interval:'month'|'year',requestId:string) =>
    apiFetch('/billing/v2/owner-test/checkout',{method:'POST',headers:{'X-Tenant-Id':tenantId},body:JSON.stringify({plan,interval,requestId})}),
  v2SandboxAvailable: (tenantId: string) =>
    apiFetch('/billing/v2/sandbox/available', { headers: { 'X-Tenant-Id': tenantId }, cache: 'no-store' }),
  v2SandboxCheckout: (tenantId: string, plan: string, interval: 'month' | 'year', requestId: string) =>
    apiFetch('/billing/v2/sandbox/checkout', { method: 'POST', headers: { 'X-Tenant-Id': tenantId }, body: JSON.stringify({ plan, interval, requestId }) }),
  v2SandboxVerify: (tenantId: string, plan: string, interval: 'month' | 'year', sessionId: string) =>
    apiFetch('/billing/v2/sandbox/verify', { method: 'POST', headers: { 'X-Tenant-Id': tenantId }, body: JSON.stringify({ plan, interval, sessionId }) }),
  getSubscription: () => apiFetch('/billing/subscription'),
  getUsage: () => apiFetch('/billing/usage'),
  getPlans: () => apiFetch('/billing/plans'),
  getCatalog: (signal?: AbortSignal) => apiFetch('/billing/catalog', { signal }),
  getStack: () => apiFetch('/billing/stack'),
  getMode: () => apiFetch('/billing/mode'),
  checkDowngrade: (planSlug: string) =>
    apiFetch('/billing/check-downgrade', { method: 'POST', body: JSON.stringify({ planSlug }) }),
  subscribe: (planSlug: string, interval: 'month' | 'year' = 'month') =>
    apiFetch('/billing/subscribe', { method: 'POST', body: JSON.stringify({ planSlug, interval }) }),
  createCheckoutSession: (planSlug: string, interval: 'month' | 'year' = 'month') =>
    apiFetch('/billing/create-checkout-session', { method: 'POST', body: JSON.stringify({ planSlug, interval }) }),
  createStackCheckout: (selection: {
    coreProduct: string;
    freeCompanionModule: string;
    additionalModules: string[];
    additionalSeats: number;
    interval?: 'month';
  }) => apiFetch('/billing/stack/checkout', { method: 'POST', body: JSON.stringify(selection) }),
  changeFreeCompanion: (moduleKey: string) =>
    apiFetch('/billing/stack/free-companion', { method: 'POST', body: JSON.stringify({ moduleKey }) }),
  createPortalSession: () =>
    apiFetch('/billing/create-portal-session', { method: 'POST' }),
  cancel: () => apiFetch('/billing/cancel', { method: 'POST' }),
  reactivate: () => apiFetch('/billing/reactivate', { method: 'POST' }),
  getHistory: () => apiFetch('/billing/history'),
};

export const aiApi = {
  getTools: () => apiFetch('/ai/tools'),
  getUsage: () => apiFetch('/ai/usage'),
  getHistory: (limit?: number) => apiFetch(`/ai/history${limit ? `?limit=${limit}` : ''}`),
  execute: (toolType: string, input: string, templateId?: string) =>
    apiFetch('/ai/execute', { method: 'POST', body: JSON.stringify({ toolType, input, templateId }) }),
  checkAccess: (toolType: string) =>
    apiFetch('/ai/check-access', { method: 'POST', body: JSON.stringify({ toolType }) }),
  getTemplates: () => apiFetch('/ai/templates'),
  createTemplate: (data: { name: string; description?: string; toolType: string; promptText: string }) =>
    apiFetch('/ai/templates', { method: 'POST', body: JSON.stringify(data) }),
  updateTemplate: (id: string, data: { name?: string; description?: string; promptText?: string }) =>
    apiFetch(`/ai/templates/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteTemplate: (id: string) => apiFetch(`/ai/templates/${id}`, { method: 'DELETE' }),
};

export const moduleApi = {
  // Task #66: tenant-scoped entitlement check. Hits GET /v1/modules/:slug
  // which is gated by `requireTenantMember` and returns
  // `getModuleForUser(user.id, ctx.tenantId, slug)` — i.e. it evaluates
  // the entitlement *for the active tenant only*, never the union of
  // every tenant the user belongs to. /apps/[slug] uses this so a user
  // who has access in tenant A cannot open the shell while their active
  // tenant is B.
  get: (slug: string) => apiFetch(`/modules/${slug}`),
};

export const meApi = {
  // Flat per-user list of modules accessible across all tenants the user
  // is a member of, collapsed by slug to the best access level. Used by
  // the My Apps launchpad.
  modules: () => apiFetch('/me/modules'),
  tenants: () => apiFetch('/me/tenants'),
  // Super-admin only — list every tenant in the platform.
  allTenants: () => apiFetch('/tenants'),
};

export const tenantApi = {
  ensurePersonal: () => apiFetch('/me/tenant/ensure', { method: 'POST' }),
  // Member listing + role/remove mutations.
  listUsers: (tenantId: string) => apiFetch(`/tenants/${tenantId}/users`),
  updateUser: (tenantId: string, userId: string, role: 'owner' | 'admin' | 'member') =>
    apiFetch(`/tenants/${tenantId}/users/${userId}`, { method: 'PATCH', body: JSON.stringify({ role }) }),
  removeUser: (tenantId: string, userId: string) =>
    apiFetch(`/tenants/${tenantId}/users/${userId}`, { method: 'DELETE' }),

  // Invites lifecycle.
  listInvites: (tenantId: string) => apiFetch(`/tenants/${tenantId}/invites`),
  createInvite: (tenantId: string, email: string, role: 'owner' | 'admin' | 'member') =>
    apiFetch(`/tenants/${tenantId}/invites`, { method: 'POST', body: JSON.stringify({ email, role }) }),
  revokeInvite: (tenantId: string, inviteId: string) =>
    apiFetch(`/tenants/${tenantId}/invites/${inviteId}`, { method: 'DELETE' }),
  resendInvite: (tenantId: string, inviteId: string) =>
    apiFetch(`/tenants/${tenantId}/invites/${inviteId}/resend`, { method: 'POST' }),
  // Task #66: copy-link fallback. Returns { acceptUrl, expiresAt } so
  // the UI can clipboard-paste the invite URL without resending the
  // email. Owner/admin only on the server.
  getInviteLink: (tenantId: string, inviteId: string) =>
    apiFetch(`/tenants/${tenantId}/invites/${inviteId}/link`),
  acceptInvite: (token: string) =>
    apiFetch(`/invites/${token}/accept`, { method: 'POST' }),
  declineInvite: (token: string) =>
    apiFetch(`/invites/${token}/decline`, { method: 'POST' }),
  // Public read used by the invite landing page to fetch the invitee's
  // email (for pre-fill) and tenant name without requiring auth.
  peekInvite: (token: string) =>
    apiFetch(`/invites/${token}/peek`),

  // Per-user, per-module access grants (owner/admin only).
  getUserModuleAccess: (tenantId: string, userId: string) =>
    apiFetch(`/tenants/${tenantId}/users/${userId}/module-access`),
  setUserModuleAccess: (
    tenantId: string,
    userId: string,
    moduleSlug: string,
    accessLevel: 'none' | 'user' | 'manager',
  ) => apiFetch(`/tenants/${tenantId}/users/${userId}/module-access`, {
    method: 'POST', body: JSON.stringify({ moduleSlug, accessLevel }),
  }),

  // Tenant module catalog (read-only listing for the active tenant).
  listModules: (tenantId: string) => apiFetch(`/tenants/${tenantId}/modules`),

  // Tenant activity feed — recent audit events, usage trend, billing summary.
  getActivity: (tenantId: string) => apiFetch(`/tenants/${tenantId}/activity`),

  // Tenant rename (owner only).
  rename: (tenantId: string, name: string) =>
    apiFetch(`/tenants/${tenantId}`, { method: 'PATCH', body: JSON.stringify({ name }) }),

  // Switch the caller's active tenant (writes users.current_tenant_id).
  switch: (tenantId: string) =>
    apiFetch(`/tenants/${tenantId}/switch`, { method: 'POST' }),
};

export const sharedPlatformApi = {
  overview: (tenantId: string) => apiFetch(`/tenants/${tenantId}/shared-platform/overview`),
  operations: (tenantId: string) => apiFetch(`/tenants/${tenantId}/shared-platform/operations`),
  saveProvider: (tenantId: string, providerKey: string, data: Record<string, unknown>) =>
    apiFetch(`/tenants/${tenantId}/shared-platform/providers/${encodeURIComponent(providerKey)}`, { method: 'PUT', body: JSON.stringify(data) }),
  webhookEndpoints: (tenantId: string) => apiFetch(`/tenants/${tenantId}/shared-platform/webhook-endpoints`),
  createWebhookEndpoint: (tenantId: string, data: Record<string, unknown>) =>
    apiFetch(`/tenants/${tenantId}/shared-platform/webhook-endpoints`, { method: 'POST', body: JSON.stringify(data) }),
  retryDeadLetter: (tenantId: string, kind: 'job' | 'webhook' | 'outbox', id: string) =>
    apiFetch(`/tenants/${tenantId}/shared-platform/dead-letters/${kind}/${id}/retry`, { method: 'POST' }),
  createServiceIdentity: (tenantId: string, data: Record<string, unknown>) =>
    apiFetch(`/tenants/${tenantId}/shared-platform/service-identities`, { method: 'POST', body: JSON.stringify(data) }),
  revokeApiToken: (tenantId: string, tokenId: string) =>
    apiFetch(`/tenants/${tenantId}/shared-platform/api-tokens/${tokenId}`, { method: 'DELETE' }),
  requestExport: (tenantId: string, data: Record<string, unknown>, idempotencyKey: string) =>
    apiFetch(`/tenants/${tenantId}/shared-platform/exports`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(data) }),
  createDownloadGrant: (tenantId: string, attachmentId: string, moduleSlug: string) =>
    apiFetch(`/tenants/${tenantId}/shared-platform/attachments/${attachmentId}/download-grant`, { method: 'POST', body: JSON.stringify({ moduleSlug }) }),
  startDataFabricWorkflow: (
    tenantId: string,
    workflowKey: string,
    input: {
      aggregateId: string;
      sourceDeepLink: string;
      idempotencyKey: string;
      sourceModuleSlug?: string;
      sourceType?: string;
      sourceKind?: string;
      expectedSourceVersion: string | number;
      payload?: Record<string, unknown>;
    },
  ) => apiFetch(`${dataFabricApiBase(tenantId)}/workflows/${encodeURIComponent(workflowKey)}`, {
    method: 'POST',
    body: JSON.stringify(input),
  }),
  dataFabricWorkflowReadiness: (tenantId: string, workflowKey: string, sourceModuleSlug?: string) => {
    const query = sourceModuleSlug ? `?sourceModuleSlug=${encodeURIComponent(sourceModuleSlug)}` : '';
    return apiFetch(`${dataFabricApiBase(tenantId)}/workflows/${encodeURIComponent(workflowKey)}/readiness${query}`);
  },
  dataFabricActivity: (tenantId: string) => apiFetch(`/tenants/${tenantId}/data-fabric/activity`),
  rescanAttachment: (tenantId: string, attachmentId: string, moduleSlug: string) =>
    apiFetch(`/tenants/${tenantId}/shared-platform/attachments/${encodeURIComponent(attachmentId)}/rescan`, { method: 'POST', body: JSON.stringify({ moduleSlug }) }),
  dataFabricRun: (tenantId: string, runId: string) => apiFetch(`${dataFabricApiBase(tenantId)}/runs/${encodeURIComponent(runId)}`),
  replayDataFabricInbox: (tenantId: string, inboxId: string) =>
    apiFetch(`/tenants/${tenantId}/data-fabric/inbox/${inboxId}/replay`, { method: 'POST' }),
};

export type TechDeckTicketPriority = 'critical' | 'high' | 'medium' | 'low';
export type TechDeckTicketStatus = 'open' | 'in_progress' | 'waiting_on_client' | 'resolved' | 'closed';

export interface TechDeckTicket {
  id: string;
  tenantId: string;
  number: number;
  createdByUserId: string;
  assignedToUserId: string | null;
  directoryOrganizationId: string | null;
  directorySiteId: string | null;
  configurationItemId: string | null;
  title: string;
  description: string | null;
  priority: TechDeckTicketPriority;
  status: TechDeckTicketStatus;
  responseDeadline: string | null;
  resolutionDeadline: string | null;
  respondedAt: string | null;
  resolvedAt: string | null;
  closedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export type TechDeckRunbookResolutionInput={ticketVersion:number;runbookId:string;runbookVersion:number;referenceEvidenceId:string;observedOutcome:string;verification:string;reviewed:true};
export type TechDeckRunbookResolutionReceipt={ticketId:string;actorId:string;commandId:string;referenceEvidenceId:string;resultEvidenceId:string;commentId:string;runbookId:string;runbookVersion:number;version:number;digest:string;recordedAt:string};
export type TechDeckTicketRunbookInput={ticketVersion:number;runbookId:string;runbookVersion:number;reviewed:true};
export type TechDeckTicketRunbookReceipt={ticketId:string;actorId:string;commandId:string;evidenceId:string;input:TechDeckTicketRunbookInput;recordedAt:string};
export type TechDeckTicketRunbookPage={tenantId:string;ticketId:string;ticketVersion:number;candidates:Array<{id:string;title:string;version:number;status:string}>;nextCursor:string|null;references:Array<{evidenceId:string;runbookId:string;version:number;title:string;recordedAt:string;current:boolean}>;moreReferences:boolean};
export type TechDeckFollowupInput={expectedVersion:number;expectedStatus:'open'|'in_progress'|'waiting_on_client';dueAt:string;reason:string;reviewed:true};
export type TechDeckFollowupReceipt={ticketId:string;actorId:string;commandId:string;commentId:string;version:number;input:TechDeckFollowupInput;recordedAt:string};
export type TechDeckRecurrenceInput={expectedVersion:number;resolvedAt:string;observedIssue:string;nextAction:string;reviewed:true};
export type TechDeckRecurrenceReceipt={ticketId:string;actorId:string;commandId:string;commentId:string;previousResolvedAt:string;version:number;recordedAt:string;digest:string};
export type TechDeckWorkLogInput={expectedVersion:number;workedAt:string;minutes:number;note:string;reviewed:true};
export type TechDeckWorkLogReceipt={ticketId:string;actorId:string;commandId:string;commentId:string;timeEntryId:string;minutes:number;workedAt:string;expectedVersion:number;recordedAt:string;digest:string};
export type TechDeckDispatchInput={expectedVersion:number;expectedAssigneeId:string|null;assignedToUserId:string|null;reason:string;reviewed:true};
export type TechDeckDispatchReceipt={commandId:string;actorId:string;ticketId:string;input:TechDeckDispatchInput;version:number;recordedAt:string};
export interface TechDeckTicketListResponse {
  tickets: TechDeckTicket[];
}

export interface TechDeckTicketCreateInput {
  title: string;
  description?: string | null;
  priority?: TechDeckTicketPriority;
  assignedToUserId?: string | null;
  responseDeadline?: string | null;
  resolutionDeadline?: string | null;
  directoryOrganizationId?: string | null;
  directorySiteId?: string | null;
  configurationItemId?: string | null;
}

export interface TechDeckTicketUpdateInput {
  title?: string;
  description?: string | null;
  priority?: TechDeckTicketPriority;
  assignedToUserId?: string | null;
  responseDeadline?: string | null;
  resolutionDeadline?: string | null;
  directoryOrganizationId?: string | null;
  directorySiteId?: string | null;
  configurationItemId?: string | null;
}

export type TechDeckAssetType = 'endpoint' | 'server' | 'workstation' | 'network' | 'network_device' | 'firewall' | 'switch' | 'access_point' | 'printer' | 'mobile' | 'application' | 'domain' | 'dns_record' | 'dhcp_scope' | 'vlan' | 'subnet' | 'ip_address' | 'public_ip' | 'isp' | 'circuit' | 'vendor' | 'license' | 'certificate' | 'warranty' | 'port_mapping' | 'configuration_item' | 'credential_reference' | 'other';
export type TechDeckAssetHealth = 'unknown' | 'healthy' | 'warning' | 'critical' | 'offline';
export type TechDeckAssetStatus = 'active' | 'inactive' | 'planned' | 'retired';
export type TechDeckRunbookPlatform = 'powershell' | 'bash' | 'network' | 'generic';
export type TechDeckRunbookRisk = 'low' | 'medium' | 'high';
export type TechDeckRunbookStatus = 'draft' | 'approved' | 'retired';

export interface TechDeckAsset {
  id: string;
  tenantId: string;
  name: string;
  type: TechDeckAssetType;
  status: TechDeckAssetStatus;
  directoryOrganizationId: string | null;
  directorySiteId: string | null;
  hostname: string | null;
  ipAddress: string | null;
  operatingSystem: string | null;
  vendor: string | null;
  product: string | null;
  model: string | null;
  serialNumber: string | null;
  macAddress: string | null;
  externalVaultReference: string | null;
  vlanNumber: number | null;
  cidr: string | null;
  gateway: string | null;
  dhcpStart: string | null;
  dhcpEnd: string | null;
  dnsServers: string[];
  health: TechDeckAssetHealth;
  lastSeenAt: string | null;
  expirationDate: string | null;
  renewalDate: string | null;
  warrantyEndDate: string | null;
  details: Record<string, string | number | boolean | null>;
  tags: string[];
  notes: string | null;
  version: number;
  updatedAt: string;
}

export interface TechDeckRunbook {
  id: string;
  tenantId: string;
  name: string;
  platform: TechDeckRunbookPlatform;
  purpose: string;
  scriptText: string;
  riskLevel: TechDeckRunbookRisk;
  status: TechDeckRunbookStatus;
  approvedByUserId: string | null;
  approvedAt: string | null;
  version: number;
  updatedAt: string;
}

export interface TechDeckHealthAlert {
  id: string;
  assetId: string;
  assetName: string;
  severity: 'warning' | 'critical' | 'offline';
  message: string;
  observedAt: string;
}

export interface TechDeckOpsResponse {
  assets: TechDeckAsset[];
  runbooks: TechDeckRunbook[];
  alerts: TechDeckHealthAlert[];
  executionEnabled: false;
}

export type PulseDeskRequestPriority = 'critical' | 'high' | 'normal' | 'low';
export type PulseDeskRequestStatus =
  | 'new'
  | 'triage'
  | 'assigned'
  | 'waiting_department'
  | 'waiting_vendor'
  | 'in_progress'
  | 'escalated'
  | 'resolved'
  | 'closed';
export type PulseDeskRequestCategory =
  | 'it_infrastructure'
  | 'medical_equipment'
  | 'supplies_inventory'
  | 'facilities_building'
  | 'housekeeping_environmental'
  | 'safety_compliance'
  | 'vendor_external'
  | 'administrative'
  | 'hr_staff'
  | 'other';
export type PulseDeskEscalationReasonCode =
  | 'patient_care_risk'
  | 'safety_risk'
  | 'department_nonresponse'
  | 'sla_breach'
  | 'resource_blocked'
  | 'other';

export interface PulseDeskDepartment {
  id: string;
  name: string;
  active: boolean;
  description: string | null;
  directoryOrganizationId: string | null;
  directorySiteId: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface PulseDeskRequest {
  id: string;
  requestNumber: string;
  summary: string;
  category: PulseDeskRequestCategory;
  priority: PulseDeskRequestPriority;
  status: PulseDeskRequestStatus;
  departmentId: string | null;
  assignedToUserId: string | null;
  locationLabel: string | null;
  isPatientImpacting: boolean;
  dueAt: string | null;
  version: number;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
  departmentName?: string | null;
  assignedToName?: string | null;
}

export interface PulseDeskRequestEvent {
  id: string;
  type: string;
  actorUserId?: string | null;
  fromStatus?: PulseDeskRequestStatus | null;
  toStatus?: PulseDeskRequestStatus | null;
  metadata?: Record<string, unknown> | null;
  createdAt: string;
}

export interface PulseDeskDepartmentsResponse {
  departments: PulseDeskDepartment[];
  capabilities: PulseDeskCapabilities;
}

export interface PulseDeskRequestsResponse {
  requests: PulseDeskRequest[];
  capabilities: PulseDeskCapabilities;
}

export interface PulseDeskRequestDetailResponse {
  request: PulseDeskRequest;
  events: PulseDeskRequestEvent[];
  capabilities: PulseDeskCapabilities;
}

export interface PulseDeskCapabilities {
  canManageWorkflow: boolean;
}

export interface PulseDeskAssignee {
  id: string;
  name: string;
}

export interface PulseDeskAssigneesResponse {
  assignees: PulseDeskAssignee[];
  capabilities: PulseDeskCapabilities;
}

export interface PulseDeskRequestFilters {
  status?: PulseDeskRequestStatus;
  priority?: PulseDeskRequestPriority;
  category?: PulseDeskRequestCategory;
  departmentId?: string;
  assignedToUserId?: string;
  isPatientImpacting?: boolean;
  search?: string;
  limit?: number;
}

export interface PulseDeskRequestCreateInput {
  summary: string;
  category: PulseDeskRequestCategory;
  priority: PulseDeskRequestPriority;
  departmentId?: string | null;
  locationLabel?: string | null;
  isPatientImpacting: boolean;
  phiAcknowledged: true;
}

export interface PulseDeskRequestUpdateInput {
  expectedVersion: number;
  summary?: string;
  category?: PulseDeskRequestCategory;
  priority?: PulseDeskRequestPriority;
  departmentId?: string | null;
  assignedToUserId?: string | null;
  locationLabel?: string | null;
  isPatientImpacting?: boolean;
  phiAcknowledged?: true;
}

export type NinjaPoolPracticeStatus = 'active' | 'completed' | 'abandoned';

export interface NinjaPoolPracticeSession {
  id: string;
  status: NinjaPoolPracticeStatus;
  shots: number;
  objectBallsPocketed: number;
  scratches: number;
  version: number;
  startedAt: string;
  completedAt: string | null;
  updatedAt: string;
}

export interface NinjaPoolPracticeSessionsResponse {
  sessions: NinjaPoolPracticeSession[];
}

export interface NinjaPoolPracticeProgressInput {
  expectedVersion: number;
  shots: number;
  objectBallsPocketed: number;
  scratches: number;
}

export interface NinjaPoolPreferences {
  aimGuide: boolean;
  tableSpeed: number;
  sound: boolean;
  vibration: boolean;
  callShotOn8: boolean;
  threeFoulRule: boolean;
}

export interface NinjaPoolProfile {
  id: string | null;
  displayName: string;
  preferences: NinjaPoolPreferences;
  version: number;
  persisted: boolean;
  updatedAt: string | null;
}

export interface NinjaPoolProfileResponse {
  profile: NinjaPoolProfile;
  progression: {
    matchesCompleted: number;
    wins: number;
    losses: number;
    localMatches: number;
    evidence: 'client_reported_server_rules';
    competitiveRanking: false;
  };
}

export type NinjaPoolMatchMode = 'bot' | 'local';
export type NinjaPoolMatchStatus = 'active' | 'completed' | 'abandoned';

export interface NinjaPoolMatch {
  id: string;
  mode: NinjaPoolMatchMode;
  status: NinjaPoolMatchStatus;
  opponentName: string;
  rulesSettings: NinjaPoolPreferences;
  logicalState: GameState;
  winnerSeat: 0 | 1 | null;
  result: 'win' | 'loss' | 'draw' | 'player_1' | 'player_2' | null;
  finishReason: string | null;
  shotCount: number;
  evidence: 'client_reported_server_rules';
  rulesVersion: 1;
  version: number;
  startedAt: string;
  completedAt: string | null;
  abandonedAt: string | null;
  updatedAt: string;
  recovered?: boolean;
}

export interface NinjaPoolShotInput {
  expectedVersion: number;
  clientShotId: string;
  shooterSeat: 0 | 1;
  calledPocket?: number;
  eightPocket?: number;
  events: ShotEvents;
}

export interface NinjaPoolMatchActionResponse {
  match: NinjaPoolMatch;
  outcome: {
    foul?: boolean;
    turnContinues?: boolean;
    potNotes?: string[];
    currentPlayer: 0 | 1;
    groupsAssigned?: boolean;
    groups?: Array<'solids' | 'stripes' | null>;
    pendingChoice: GameState['pendingChoice'];
    gameOver?: GameState['gameOver'];
    evidence: string;
  };
  idempotent: boolean;
}

export type NinjaPoolOnlineStatus = 'waiting' | 'active' | 'completed' | 'abandoned' | 'expired';
export type NinjaPoolOnlineRole = 'host' | 'guest';

export interface NinjaPoolOnlineRoom {
  id: string;
  code: string;
  status: NinjaPoolOnlineStatus;
  role: NinjaPoolOnlineRole;
  players: [
    { seat: 0; name: string; role: 'host'; connected: boolean },
    { seat: 1; name: string; role: 'guest'; joined: boolean; connected: boolean },
  ];
  rulesSettings: NinjaPoolPreferences;
  authoritativeState: GameState;
  stateHash: string;
  pendingShot: { expectedVersion: number; clientShotId: string; shooterSeat: 0 | 1; shot: Shot } | null;
  sequenceNumber: number;
  version: number;
  expiresAt: string;
  lastActivityAt: string;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BrandForgeBrand {
  directoryOrganizationId?: string | null;
  sharedCustomer?: SharedCustomer | null;
  id: string;
  name: string;
  description: string | null;
  primaryColor: string | null;
  secondaryColor: string | null;
  accentColor: string | null;
  headingFont: string | null;
  bodyFont: string | null;
  voiceTone: string | null;
  guidelines: string | null;
  logoAttachmentId: string | null;
  assetSummary: string[];
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface BrandForgePersona {
  id: string;
  name: string;
  ageRange: string | null;
  location: string | null;
  interests: string | null;
  painPoints: string | null;
  goals: string | null;
  channels: string[];
  description: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface BrandForgeCampaign {
  id: string;
  brandId: string | null;
  personaId: string | null;
  name: string;
  objective: string | null;
  targetAudience: string | null;
  coreMessage: string | null;
  offer: string | null;
  status: 'draft' | 'planning' | 'producing' | 'review' | 'scheduled' | 'active' | 'completed' | 'archived';
  channels: string[];
  startAt: string | null;
  endAt: string | null;
  budgetCents: number | null;
  notes: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface BrandForgeCopyAsset {
  id: string;
  brandId: string | null;
  campaignId: string | null;
  title: string;
  content: string;
  copyType: string;
  channel: string | null;
  tone: string | null;
  status: 'draft' | 'review' | 'approved' | 'published' | 'archived';
  generationId: string | null;
  favorite: boolean;
  scores: Record<string, number | string>;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface BrandForgeCalendarItem {
  id: string;
  brandId: string | null;
  campaignId: string | null;
  copyAssetId: string | null;
  title: string;
  description: string | null;
  itemType: string;
  channel: string | null;
  scheduledAt: string;
  status: 'idea' | 'draft' | 'review' | 'scheduled' | 'published' | 'cancelled';
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface BrandForgeGeneration {
  id: string;
  brandId: string | null;
  campaignId: string | null;
  generationType: 'copy' | 'strategy' | 'campaign_ideas';
  idempotencyKey: string;
  inputSummary: Record<string, unknown>;
  output: Record<string, unknown>;
  provider: string;
  model: string;
  providerVersion: string;
  tokenCount: number;
  durationMs: number;
  createdAt: string;
}

export interface SnapProofCase {
  id: string;
  reference: string;
  title: string;
  description: string | null;
  caseType: string;
  sourceContext: Record<string, unknown>;
  status: 'draft' | 'collecting' | 'in_review' | 'approved' | 'rejected' | 'archived';
  retentionUntil: string | null;
  legalHold: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
  evidenceCount?: number;
}

export interface SnapProofEvidence {
  id: string;
  caseId: string;
  title: string;
  evidenceType: 'photo' | 'document' | 'screenshot' | 'log' | 'note';
  description: string | null;
  capturedAt: string;
  sourceType: string;
  sourceReference: string | null;
  status: 'captured' | 'in_review' | 'verified' | 'rejected' | 'archived';
  attachmentId: string | null;
  attachmentSha256: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  caseReference?: string;
  caseTitle?: string;
}

export interface SnapProofReport {
  id: string;
  caseId: string;
  title: string;
  status: 'draft' | 'in_review' | 'approved' | 'rejected' | 'archived';
  content: Record<string, unknown>;
  contentHash: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  caseReference?: string;
  caseTitle?: string;
}

export type NativeWorkflowModuleSlug = 'torqueshed' | 'snapproofos' | 'church-ops' | 'consignment' | 'permit-warranty' | 'food-truck-ops' | 'hoa-property-management' | 'pet-service-manager';

export interface ModuleWorkflowItem {
  id: string;
  tenantId: string;
  createdByUserId: string;
  moduleSlug: NativeWorkflowModuleSlug;
  itemType: string;
  title: string;
  status: string;
  summary: string | null;
  data: Record<string, string | number | boolean | null>;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface ModuleWorkflowListResponse {
  items: ModuleWorkflowItem[];
  itemType: string;
  statuses: string[];
}

export interface FaultlineChallengeSummary {
  id: string;
  slug: string;
  title: string;
  category: string;
  difficulty: string;
  scope: 'personal' | 'tenant';
  status: 'draft' | 'published' | 'retired';
  ownerUserId: string;
  currentVersionNumber: number;
  publishedVersionNumber: number | null;
  version: number;
  attemptCount?: number;
  passCount?: number;
  bestScore?: number | null;
  bestPercentage?: number | null;
  bestTier?: string | null;
  publishedAt?: string | null;
  updatedAt?: string | null;
  sourceId?: string | null;
  estimatedMinutes?: number;
  shortSummary?: string;
  mobileSummary?: string;
  sourceProductId?: string;
  requiredEntitlements?: string[];
  requiredToolSlugs?: string[];
  previewSymptoms?: string[];
  previewSystems?: string[];
  tags?: string[];
  isStarter?: boolean;
  isFeatured?: boolean;
  isDailyEligible?: boolean;
  isSandboxEligible?: boolean;
  sortOrder?: number;
}

export interface FaultlineCatalogResponse {
  challenges: FaultlineChallengeSummary[];
  total: number;
  facets: {
    total: number;
    categories: Record<string, number>;
    difficulties: Record<string, number>;
  };
}

export interface FaultlineChallengeContent {
  schemaVersion: 1;
  description: string;
  briefing: string;
  symptoms: Array<{ id: string; description: string; severity: string }>;
  rootCauseOptions: Array<{ id: string; title: string }>;
  evidence: Array<{ id: string; title: string; category: string; importance: string; description?: string }>;
  hints: Array<{ level: number; label: string; scorePenalty: number; text?: string }>;
  commands: Array<{ command: string; aliases: string[]; description: string }>;
  events: Array<{ id: string; timestamp: string; source: string; level: string; message: string }>;
  tickets: Array<{ id: string; author: string; role: string; timestamp: string }>;
  availableTools: string[];
}

export interface FaultlineSessionBundle {
  session: {
    id: string;
    challengeId: string;
    challengeTitle?: string;
    challengeSlug?: string;
    challengeVersionNumber: number;
    assignmentId?: string | null;
    mode: 'standard' | 'daily' | 'preview' | 'assignment' | 'chaos';
    state: 'active' | 'completed' | 'abandoned';
    unlockedEvidence: string[];
    hintsUsed: number[];
    actionCount: number;
    riskyActionCount: number;
    score?: number | null;
    scorePercentage?: number | null;
    tier?: string | null;
    passed?: boolean | null;
    version: number;
    startedAt: string;
    completedAt?: string | null;
  };
  challenge: FaultlineChallengeContent;
  evidence: FaultlineChallengeContent['evidence'];
  actions: Array<{
    id: string;
    sequenceNumber: number;
    kind: string;
    targetKey: string;
    output: string;
    evidenceUnlocked: string[];
    risky: boolean;
    hintPenalty: number;
    createdAt: string;
  }>;
  submission?: Record<string, any> | null;
  debrief?: Record<string, any>;
}

export interface FaultlineAssignment {
  id: string;
  challengeId: string;
  challengeTitle: string;
  challengeSlug: string;
  assigneeUserId: string;
  assigneeName?: string | null;
  assigneeEmail?: string | null;
  title?: string | null;
  instructions?: string | null;
  dueAt?: string | null;
  status: 'assigned' | 'in_progress' | 'completed' | 'canceled';
  version: number;
}

export interface TradeFlowKitLineItem { description: string; quantity: number; unitPriceCents: number }
export interface TradeFlowKitCustomer {
  id: string; name: string; phone: string | null; email: string | null;
  address: string | null; notes: string | null; organizationId?: string | null;
  primaryContactId?: string | null; version: number;
}
export interface TradeFlowKitCustomerImportRow {
  name: string; phone?: string; email?: string; address?: string; notes?: string;
}
export interface TradeFlowKitCustomerImportResult {
  imported: number;
  skipped: number;
  errors: Array<{ row: number; code: string; field?: string }>;
  skippedRows: Array<{ row: number; reason: 'duplicate_name' | 'duplicate_email' | 'duplicate_phone' | 'duplicate_source' }>;
  customers: Array<{ id: string }>;
}
export interface TradeFlowKitJobImportRow {
  customerName: string; title: string; description?: string; status?: string; priority?: string;
  scheduledStart?: string; scheduledEnd?: string; internalNotes?: string;
}
export interface TradeFlowKitInvoiceImportRow {
  invoiceRef?: string; customerName: string; status?: string; dueDate?: string; taxRate?: string;
  discount?: string; notes?: string; itemDescription?: string; itemQty?: string; itemUnitPrice?: string;
}
export interface TradeFlowKitRecordImportResult {
  imported: number;
  skipped: number;
  errors: Array<{ row: number; code: string; field?: string }>;
  skippedRows: Array<{ row: number; reason: 'duplicate_source' }>;
  jobs?: Array<{ id: string }>;
  invoices?: Array<{ id: string }>;
}
export interface TradeFlowKitJob {
  id: string; customerId: string; number: number | null; title: string;
  description: string | null; internalNotes?: string | null; status: string; priority: string;
  version: number; workflowStageId?: string | null; scheduledStart?: string | null;
  scheduledEnd?: string | null; updatedAt?: string;
}
export interface TradeFlowKitTask {
  id: string; jobId: string; title: string; description: string | null;
  status: 'todo' | 'in_progress' | 'blocked' | 'completed' | 'canceled';
  priority: 'low' | 'normal' | 'high' | 'urgent'; assignedToUserId: string | null;
  dueAt: string | null; sortOrder: number; workflowStageId?: string | null; completedAt: string | null; version: number;
  jobTitle?: string; customerId?: string; customerName?: string; stageName?: string | null; stageColor?: string | null;
}
export interface TradeFlowKitWorkflowStage {
  id: string; workflowId: string; name: string; color: string; position: number;
  mappedStatus: string | null; version: number;
}
export interface TradeFlowKitWorkflow {
  id: string; name: string; description: string; entityType: 'job' | 'task';
  isDefault: boolean; version: number; stages: TradeFlowKitWorkflowStage[];
}
export interface TradeFlowKitTaskList {
  items: TradeFlowKitTask[];
  pagination: { total: number; limit: number; offset: number; returned: number };
}
export interface TradeFlowKitActivity {
  id: string; action: string; entityType: string; entityId: string | null;
  metadata: Record<string, unknown> | null; userId: string; createdAt: string;
}
export interface TradeFlowKitRecurringSchedule {
  id: string;
  name: string;
  payload: {
    customerId?: string;
    siteId?: string | null;
    assignedToUserId?: string | null;
    title?: string;
    description?: string | null;
    priority?: string;
    durationMinutes?: number;
  };
  intervalSeconds: number;
  nextRunAt: string;
  enabled: boolean;
  lastEnqueuedAt: string | null;
  lastErrorCode: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface TorqueShedVehicle {
  id: string; ownerUserId: string; nickname: string | null; year: number; make: string; model: string;
  trim: string | null; engine: string | null; transmission: string | null; drivetrain: string | null;
  currentMileage: number | null; ownershipStatus: string; visibility: 'private' | 'tenant' | 'public_build';
  vinMasked: string | null; notes: string | null; version: number; updatedAt: string;
}
export interface TorqueShedDiagnostic {
  id: string; vehicleId: string; title: string; customerConcern: string; symptoms: string | null;
  conditions: Record<string, unknown>; confirmedCause: string | null; repairPerformed: string | null;
  verification: string | null; resolution: string | null; status: string; visibility: 'private' | 'tenant';
  version: number; updatedAt: string; year?: number; make?: string; model?: string; nickname?: string | null;
}
export interface TorqueShedDashboard {
  metrics: { vehicles: number; serviceRecords: number; builds: number; diagnostics: number; reminders: number; serviceCostMinor: string | number };
  generatedAt: string;
}

export interface TorqueShedMarketplaceListing {
  id: string; sellerUserId: string; categorySlug?: string; categoryName?: string;
  listingType: 'sell' | 'wanted' | 'trade'; status: 'draft' | 'published' | 'sold' | 'expired' | 'archived' | 'removed';
  condition: 'new' | 'excellent' | 'working' | 'parts'; title: string; description: string;
  priceMinor: number | null; currency: string; negotiable: boolean; locality: string | null; region: string | null;
  favorited?: boolean; favoriteCount?: number; sellerDisplayName?: string | null; version: number; expiresAt?: string | null;
}

export interface TorqueShedCommunityPost {
  id: string; authorUserId: string; topicSlug?: string; topicName?: string; authorDisplayName?: string | null;
  title: string; body: string; status: 'draft' | 'published' | 'hidden' | 'removed' | 'archived';
  visibility: 'public' | 'followers' | 'private'; commentCount?: number; reactionCount?: number;
  viewerReaction?: 'like' | 'helpful' | 'insightful' | null; version: number; createdAt: string; updatedAt: string;
}

export interface TorqueShedCommunityComment {
  id: string; postId: string; parentId: string | null; authorUserId: string; authorDisplayName?: string | null;
  body: string; status: string; reactionCount?: number; viewerReaction?: string | null; version: number; createdAt: string;
}

export interface TorqueAssistResult {
  status: 'follow_up_required' | 'plan_ready';
  summary: string;
  facts: Array<{ source: 'observed' | 'user_entered'; statement: string }>;
  assumptions: string[];
  hypotheses: Array<{
    rank: number;
    description: string;
    confidence: 'low' | 'medium';
    supportingEvidence: string[];
    contradictingEvidence: string[];
  }>;
  safetyWarnings: Array<{ category: string; warning: string; escalation: string }>;
  recommendedTests: Array<{
    priority: number;
    title: string;
    rationale: string;
    procedure: string;
    stopConditions: string[];
  }>;
  followUpQuestions: string[];
  disclaimer: string;
}
export interface TorqueAssistResponse {
  assistRequestId: string;
  diagnosticSessionId: string;
  status: string;
  result: TorqueAssistResult;
  estimatedUnits: number;
  actualUnits: number;
  provider: string;
  model: string;
  providerVersion: string;
  latencyMs: number;
  reservationId: string | null;
  reservedUnits: number;
  releasedUnits: number;
  remainingBalance: number;
  correlationId: string;
  replayed: boolean;
}
export interface TorqueAssistStatus {
  provider: { name: string; state: 'configured' | 'test' | 'disabled' };
  payments: { name: string; state: 'configured' | 'test' | 'disabled' };
  purchaseReadiness: {
    ready: boolean;
    code: string;
    userMessage: string;
    retryable: boolean;
    administratorAction: string;
    providerMode: 'test' | 'live' | 'disabled';
    catalogVersion: string | null;
    checks: Array<{ key: string; ready: boolean; code: string }>;
  };
  balance: number;
  ledgerBalance: number;
  reservedUnits: number;
  availableBalance: number;
  consumptionMode: 'paid_credits_only';
  reservationReaper: { expiredCount: number };
  packages: Array<{
    key: string;
    name: string;
    units: number;
    amountMinor: number;
    currency: string;
  }>;
  limits: { userPerMinute: number; tenantPerMinute: number; maximumContextCharacters: number };
  ledgerAuthoritative: true;
}
export interface TorqueTokenPurchaseStatus {
  purchaseId: string;
  state: 'creating_checkout' | 'checkout_open' | 'payment_pending' | 'paid_pending_credit' | 'credited' |
    'cancelled' | 'expired' | 'failed' | 'refunded' | 'disputed';
  diagnosticSessionId: string | null;
  packageKey: string;
  units: number;
  amountMinor: number;
  currency: string;
  failureCode: string | null;
  credited: boolean;
  terminal: boolean;
  catalogVersion: string | null;
  providerMode: 'test' | 'live';
  paymentIntentId: string | null;
  settlementPolicy: {
    state: 'none' | 'refund_review' | 'dispute_frozen' | 'dispute_lost';
    units: number;
  };
  balance: number;
  updatedAt: string;
  creditedAt: string | null;
  checkoutCreatedAt: string | null;
  authority: 'operatoros_ledger';
}

export interface PulseDeskServiceTicket {
  id: string;
  humanId: string;
  number: number;
  summary: string;
  description: string;
  locationLabel: string | null;
  status: PulseDeskRequestStatus;
  priority: PulseDeskRequestPriority;
  category: PulseDeskRequestCategory;
  ticketTypeKey: string;
  directoryOrganizationId: string | null;
  directorySiteId: string | null;
  requesterContactId: string | null;
  departmentId: string | null;
  assetId: string | null;
  queueId: string | null;
  teamId: string | null;
  assignedToUserId: string | null;
  slaPolicyId: string | null;
  responseDueAt: string | null;
  resolutionDueAt: string | null;
  firstRespondedAt: string | null;
  resolvedAt: string | null;
  closedAt: string | null;
  archivedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  sla: { state: 'due' | 'at_risk' | 'overdue' | 'met'; responseOverdue: boolean; resolutionOverdue: boolean };
}

export interface PulseDeskServiceTicketDetail {
  ticket: PulseDeskServiceTicket;
  messages: Array<{ id: string; visibility: 'requester' | 'internal'; body: string; authorUserId: string; createdAt: string }>;
  events: Array<{ id: string; eventType: string; visibility: 'requester' | 'internal'; metadata: Record<string, unknown>; createdAt: string }>;
  timeEntries: Array<{ id: string; minutes: number; workType: string; description: string | null; userId: string; createdAt: string }>;
  assignments: Array<{ id: string; assignedToUserId: string | null; queueId: string | null; teamId: string | null; assignedAt: string; endedAt: string | null }>;
  slaEvents: Array<{ id: string; eventType: string; occurredAt: string; targetAt: string | null }>;
  vendorEngagements: Array<Record<string, unknown>>;
  tags: Array<{ id: string; name: string; color: string | null }>;
  capabilities: { canViewInternal: boolean; canManage: boolean };
}

export interface PulseDeskServiceConfiguration {
  queues: Array<{ id: string; name: string; description: string | null; active: boolean; version: number }>;
  teams: Array<{ id: string; queueId: string | null; name: string; active: boolean; version: number }>;
  options: Array<{ id: string; kind: string; key: string; name: string; active: boolean; version: number }>;
  slaPolicies: Array<{ id: string; name: string; responseMinutes: number; resolutionMinutes: number; atRiskPercent: number; defaultPolicy: boolean; active: boolean; version: number }>;
  departments: PulseDeskDepartment[];
  defaults: { statuses: string[]; priorities: string[]; categories: string[]; types: string[] };
}

export interface PulseDeskServiceDashboard {
  metrics: { tickets: number; openTickets: number; atRisk: number; overdue: number; operationalAssets: number; pendingSupplyRequests: number; openFacilityRequests: number; timeMinutes: number };
  byStatus: Record<string, number>;
  generatedAt: string;
}

export interface TechDeckConfigurationRelationship {
  id: string; sourceAssetId: string; targetAssetId: string; relationshipType: string; notes: string | null; createdAt: string;
}
export interface TechDeckDocument {
  id: string; title: string; slug: string; pageType: string; summary: string | null; content: string;
  status: 'draft' | 'in_review' | 'approved' | 'published' | 'archived'; minimumRole: 'member' | 'admin' | 'owner';
  tags: string[]; version: number; updatedAt: string; directoryOrganizationId: string | null; directorySiteId: string | null;
  resolutionSources?: Array<{ incidentId: string; sourceRevision: number; documentVersion: number; currentRevision: number; minimumRole: string }>;
  revisions?: Array<{ id: string; version: number; title: string; content: string; status: string; changeNote: string | null }>;
}
export interface TechDeckEvidence {
  id: string; title: string; evidenceType: string; summary: string | null; configurationItemId: string | null; documentId: string | null; ticketId: string | null; observedAt: string | null; createdAt: string;
}
export interface TechDeckReportSnapshot {
  reportType?: string;
  configurationItems?: {
    total?: number;
    byType?: Record<string, number>;
    byStatus?: Record<string, number>;
    byHealth?: Record<string, number>;
  };
  tickets?: { total?: number; byStatus?: Record<string, number>; byPriority?: Record<string, number> };
  evidenceCount?: number;
  time?: { entries?: number; minutes?: number; billableMinutes?: number };
}
export interface TechDeckReport {
  id: string; name: string; reportType: string; sha256: string; snapshot: TechDeckReportSnapshot; createdAt: string;
}
export interface TechDeckTimeEntry {
  id: string; ticketId: string | null; configurationItemId: string | null; workedAt: string; minutes: number; billable: boolean; notes: string | null;
}
export interface TechDeckWorkspaceResponse {
  configurationItems: TechDeckAsset[];
  relationships: TechDeckConfigurationRelationship[];
  folders: Array<{ id: string; name: string; parentId: string | null }>;
  documents: TechDeckDocument[];
  evidence: TechDeckEvidence[];
  reports: TechDeckReport[];
  timeEntries: TechDeckTimeEntry[];
  comments: Array<{ id: string; ticketId: string; body: string; createdAt: string }>;
  alerts: TechDeckAsset[];
  lifecycleDue: TechDeckAsset[];
  incomplete: TechDeckAsset[];
  execution: { enabled: false; reason: string };
}
export interface TechDeckLiteralWorkspaceResponse {
  appointments: Array<Record<string, any>>;
  schedules: Array<Record<string, any>>;
  portalAssignments: Array<Record<string, any>>;
  licenseProducts: Array<Record<string, any>>;
  statusPages: Array<Record<string, any>>;
  intakeSpaces: Array<Record<string, any>>;
  intakeRequests: Array<Record<string, any>>;
  apiTokens: Array<Record<string, any>>;
  webhooks: Array<Record<string, any>>;
  exports: Array<{
    id: string;
    export_type: string;
    format: string;
    status: 'pending' | 'processing' | 'retry' | 'completed' | 'dead_letter' | 'cancelled';
    result_attachment_id: string | null;
    attachment_scan_status: 'pending' | 'clean' | 'unavailable' | 'infected' | 'error' | null;
    last_error_code: string | null;
    created_at: string;
    completed_at: string | null;
    expires_at: string | null;
  }>;
}
export interface TradeFlowKitPayment { id: string; invoiceId: string; amountCents: number; method: string; status: string; paidAt: string; }
export interface TradeFlowKitSettings {
  tenantId: string; jobPrefix: string; quotePrefix: string; invoicePrefix: string;
  defaultTaxRateBps: number; defaultHourlyRateCents: number; paymentTermsDays: number;
  currency: string; timezone: string; version: number;
}
export interface TradeFlowKitOperationsResponse {
  jobs: TradeFlowKitJob[]; tasks: TradeFlowKitTask[]; payments: TradeFlowKitPayment[];
  settings: TradeFlowKitSettings | null;
  metrics: { leads: number; jobs: number; tasks: number; completed_tasks: number; invoiced_cents: string; collected_cents: string; outstanding_cents: string };
  pagination: { limit: number; offset: number; returned: number };
}
export interface TradeFlowKitSavedView {
  id: string;
  resource: 'jobs' | 'tasks' | 'leads' | 'customers' | 'quotes' | 'invoices';
  name: string;
  filters: Record<string, string>;
  sort: { field: string; direction: 'asc' | 'desc' };
  isShared: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
  owned: boolean;
}
export interface TradeFlowKitQuote {
  id: string; number: number | null; customerId: string; jobId: string | null; status: string; lineItems: TradeFlowKitLineItem[];
  subtotalCents: number; taxRateBps: number; taxCents: number; discountCents: number; totalCents: number;
  notes: string | null; expiresAt: string | null; version: number;
}
export interface TradeFlowKitInvoice extends TradeFlowKitQuote {
  sourceId?: string|null;
  sourceQuoteId: string | null; dueDate: string | null; paidAt: string | null;
  paidCents: number; balanceCents: number; paymentMethod: string | null; paymentReference: string | null;
}
export interface TradeFlowKitRevenueResponse {
  customers: TradeFlowKitCustomer[]; jobs: TradeFlowKitJob[];
  quotes: TradeFlowKitQuote[]; invoices: TradeFlowKitInvoice[];
}
export type TradeFlowKitRevenueKind = keyof TradeFlowKitRevenueResponse;
export type TradeFlowKitRevenueRecord<K extends TradeFlowKitRevenueKind> = TradeFlowKitRevenueResponse[K][number];
export interface TradeFlowKitRevenueRelated {
  customers: Array<Pick<TradeFlowKitCustomer, 'id' | 'name'> & { deletedAt: string | null }>;
  jobs: Array<Pick<TradeFlowKitJob, 'id' | 'customerId' | 'title'> & { deletedAt: string | null }>;
  invoicedQuoteIds: string[];
}
export interface TradeFlowKitRevenuePage<K extends TradeFlowKitRevenueKind> {
  items: Array<TradeFlowKitRevenueRecord<K>>;
  nextCursor: string | null;
  related: TradeFlowKitRevenueRelated;
}
export interface TradeFlowKitSearchResponse {
  query: string;
  leads: Array<{ id: string; name: string; status: string; serviceType: string | null }>;
  customers: Array<{ id: string; name: string; email: string | null; phone: string | null }>;
  jobs: Array<{ id: string; title: string; status: string; number: number | null; customerName: string }>;
  tasks: Array<{ id: string; title: string; status: string; priority: string; jobId: string; jobTitle: string }>;
  organizations: Array<{ id: string; name: string; type: string; status: string }>;
  contacts: Array<{ id: string; firstName: string; lastName: string; email: string | null; phone: string | null }>;
  quotes: Array<{ id: string; number: number | null; status: string; totalCents: number; customerName: string }>;
  invoices: Array<{ id: string; number: number | null; status: string; totalCents: number; balanceCents: number; customerName: string }>;
  total: number;
}
export interface TradeFlowKitTrashResponse {
  customers: Array<Pick<TradeFlowKitCustomer, 'id' | 'name' | 'email' | 'phone' | 'version'> & { deletedAt: string }>;
  jobs: Array<Pick<TradeFlowKitJob, 'id' | 'customerId' | 'number' | 'title' | 'status' | 'version'> & { deletedAt: string }>;
  invoices: Array<Pick<TradeFlowKitInvoice, 'id' | 'customerId' | 'jobId' | 'number' | 'status' | 'totalCents' | 'balanceCents' | 'version'> & { deletedAt: string;fieldReviewed?:boolean }>;
  hasMore: { customers: boolean; jobs: boolean; invoices: boolean };
}
export interface TradeFlowKitBulkRecord { id: string; expectedVersion: number }
export interface TradeFlowKitBulkResult {
  ok: true;
  operation: 'job_status' | 'job_restore' | 'invoice_restore' | 'invoice_mark_paid';
  count: number;
  replay: boolean;
  status?: string;
  totalCents?: number;
  records: Array<{ id: string; version: number; paymentId?: string; amountCents?: number }>;
}

export interface SharedCustomer {
  id: string; name: string; website: string | null; email: string | null;
  phone: string | null; address: string | null; contactId: string | null; version: number; revision: string;
}
export const sharedCustomersApi = {
  update: (moduleSlug: string, customer: SharedCustomer): Promise<SharedCustomer> => apiFetch(`/modules/${encodeURIComponent(moduleSlug)}/shared-customers/${encodeURIComponent(customer.id)}`, { method: 'PATCH', body: JSON.stringify({ expectedRevision: customer.revision, name: customer.name, email: customer.email || null, phone: customer.phone || null, address: customer.address || null, website: customer.website || null }) }),
  list: (moduleSlug: string, search = '', offset = 0): Promise<{ customers: SharedCustomer[]; canWrite: boolean; pagination: { hasMore: boolean } }> =>
    apiFetch(`/modules/${encodeURIComponent(moduleSlug)}/shared-customers?search=${encodeURIComponent(search)}&offset=${offset}`) as Promise<any>,
};

export type DirectoryModuleSlug = 'tradeflowkit' | 'techdeck' | 'pulsedesk';
export interface DirectoryPagination { total: number; limit: number; offset: number; hasMore: boolean }
export interface DirectoryOrganization {
  id: string; tenantId: string; name: string; type: 'customer' | 'client' | 'vendor' | 'partner' | 'facility' | 'other';
  status: 'active' | 'inactive'; website: string | null; notes: string | null; version: number; archivedAt: string | null;
}
export interface DirectoryContact {
  id: string; tenantId: string; firstName: string; lastName: string; email: string | null; phone: string | null;
  title: string | null; status: 'active' | 'inactive'; version: number; archivedAt: string | null;
}
export interface DirectoryAddress {
  id: string; label: string | null; line1: string; line2: string | null; city: string; region: string;
  postalCode: string; countryCode: string; version: number;
}
export interface DirectorySite {
  id: string; tenantId: string; organizationId: string; name: string; type: string; status: 'active' | 'inactive';
  timezone: string | null; notes: string | null; version: number; address: DirectoryAddress | null; organization: DirectoryOrganization;
}
export interface DirectoryOrganizationDetail {
  organization: DirectoryOrganization;
  contacts: Array<DirectoryContact & { association: { id: string; role: string | null; isPrimary: boolean } }>;
  sites: DirectorySite[];
  relationships: Array<{ id: string; fromOrganizationId: string; toOrganizationId: string; type: string; notes: string | null; version: number }>;
  profile: Record<string, unknown> | null;
}

const directoryPath = (slug: DirectoryModuleSlug, path: string) => `/modules/${slug}/directory${path}`;
export const directoryApi = {
  organizations: {
    list: (slug: DirectoryModuleSlug, search = ''): Promise<{ organizations: DirectoryOrganization[]; pagination: DirectoryPagination }> =>
      apiFetch(directoryPath(slug, `/organizations?limit=50&sort=name${search ? `&search=${encodeURIComponent(search)}` : ''}`)) as Promise<any>,
    get: (slug: DirectoryModuleSlug, id: string): Promise<DirectoryOrganizationDetail> =>
      apiFetch(directoryPath(slug, `/organizations/${encodeURIComponent(id)}`)) as Promise<DirectoryOrganizationDetail>,
    create: (slug: DirectoryModuleSlug, input: { name: string; type: DirectoryOrganization['type']; website?: string; notes?: string }): Promise<DirectoryOrganization> =>
      apiFetch(directoryPath(slug, '/organizations'), { method: 'POST', body: JSON.stringify(input) }) as Promise<DirectoryOrganization>,
    update: (slug: DirectoryModuleSlug, id: string, input: { expectedVersion: number; name?: string; type?: DirectoryOrganization['type']; website?: string | null; notes?: string | null; status?: DirectoryOrganization['status'] }): Promise<DirectoryOrganization> =>
      apiFetch(directoryPath(slug, `/organizations/${encodeURIComponent(id)}`), { method: 'PATCH', body: JSON.stringify(input) }) as Promise<DirectoryOrganization>,
    archive: (slug: DirectoryModuleSlug, id: string, expectedVersion: number): Promise<DirectoryOrganization> =>
      apiFetch(directoryPath(slug, `/organizations/${encodeURIComponent(id)}`), { method: 'DELETE', body: JSON.stringify({ expectedVersion }) }) as Promise<DirectoryOrganization>,
    associateContact: (slug: DirectoryModuleSlug, id: string, contactId: string, role?: string): Promise<unknown> =>
      apiFetch(directoryPath(slug, `/organizations/${encodeURIComponent(id)}/contacts`), { method: 'POST', body: JSON.stringify({ contactId, role, isPrimary: false }) }),
    removeContact: (slug: DirectoryModuleSlug, id: string, contactId: string): Promise<{ ok: true }> =>
      apiFetch(directoryPath(slug, `/organizations/${encodeURIComponent(id)}/contacts/${encodeURIComponent(contactId)}`), { method: 'DELETE' }) as Promise<{ ok: true }>,
    profile: (slug: DirectoryModuleSlug, id: string, input: Record<string, unknown>): Promise<Record<string, unknown>> =>
      apiFetch(directoryPath(slug, `/organizations/${encodeURIComponent(id)}/profile`), { method: 'PUT', body: JSON.stringify(input) }) as Promise<Record<string, unknown>>,
  },
  contacts: {
    list: (slug: DirectoryModuleSlug, search = ''): Promise<{ contacts: DirectoryContact[]; pagination: DirectoryPagination }> =>
      apiFetch(directoryPath(slug, `/contacts?limit=50${search ? `&search=${encodeURIComponent(search)}` : ''}`)) as Promise<any>,
    create: (slug: DirectoryModuleSlug, input: { firstName: string; lastName?: string; email?: string; phone?: string; title?: string }): Promise<DirectoryContact> =>
      apiFetch(directoryPath(slug, '/contacts'), { method: 'POST', body: JSON.stringify(input) }) as Promise<DirectoryContact>,
    update: (slug: DirectoryModuleSlug, id: string, input: { expectedVersion: number; firstName?: string; lastName?: string; email?: string | null; phone?: string | null; title?: string | null }): Promise<DirectoryContact> =>
      apiFetch(directoryPath(slug, `/contacts/${encodeURIComponent(id)}`), { method: 'PATCH', body: JSON.stringify(input) }) as Promise<DirectoryContact>,
    archive: (slug: DirectoryModuleSlug, id: string, expectedVersion: number): Promise<DirectoryContact> =>
      apiFetch(directoryPath(slug, `/contacts/${encodeURIComponent(id)}`), { method: 'DELETE', body: JSON.stringify({ expectedVersion }) }) as Promise<DirectoryContact>,
  },
  sites: {
    list: (slug: DirectoryModuleSlug, search = ''): Promise<{ sites: DirectorySite[]; pagination: DirectoryPagination }> =>
      apiFetch(directoryPath(slug, `/sites?limit=50${search ? `&search=${encodeURIComponent(search)}` : ''}`)) as Promise<any>,
    create: (slug: DirectoryModuleSlug, input: Record<string, unknown>): Promise<DirectorySite> =>
      apiFetch(directoryPath(slug, '/sites'), { method: 'POST', body: JSON.stringify(input) }) as Promise<DirectorySite>,
    update: (slug: DirectoryModuleSlug, id: string, input: Record<string, unknown>): Promise<DirectorySite> =>
      apiFetch(directoryPath(slug, `/sites/${encodeURIComponent(id)}`), { method: 'PATCH', body: JSON.stringify(input) }) as Promise<DirectorySite>,
    archive: (slug: DirectoryModuleSlug, id: string, expectedVersion: number): Promise<DirectorySite> =>
      apiFetch(directoryPath(slug, `/sites/${encodeURIComponent(id)}`), { method: 'DELETE', body: JSON.stringify({ expectedVersion }) }) as Promise<DirectorySite>,
    associateContact: (slug: DirectoryModuleSlug, id: string, contactId: string, role?: string): Promise<unknown> =>
      apiFetch(directoryPath(slug, `/sites/${encodeURIComponent(id)}/contacts`), { method: 'POST', body: JSON.stringify({ contactId, role, isPrimary: false }) }),
  },
  relationships: {
    create: (slug: DirectoryModuleSlug, input: { fromOrganizationId: string; toOrganizationId: string; type: string; notes?: string }): Promise<unknown> =>
      apiFetch(directoryPath(slug, '/relationships'), { method: 'POST', body: JSON.stringify(input) }),
  },
};

// Task #72 — backend persistence for the polished module shells.
// Each helper hits `/v1/modules/{slug}/...`, whose route group is gated by
// `requireTenantMember` plus `requireTenantModuleAccess(slug)`, and stamps the
// active tenant from the X-Tenant-Id header that `apiFetch` already sets.
export const moduleShellApi = {
  workflows: {
    list: (slug: NativeWorkflowModuleSlug, status?: string): Promise<ModuleWorkflowListResponse> =>
      apiFetch(`/modules/${slug}/work-items${status ? `?status=${encodeURIComponent(status)}` : ''}`) as Promise<ModuleWorkflowListResponse>,
    create: (
      slug: NativeWorkflowModuleSlug,
      input: { title: string; summary?: string | null; data?: Record<string, string | number | boolean | null> },
    ): Promise<ModuleWorkflowItem> => apiFetch(`/modules/${slug}/work-items`, {
      method: 'POST',
      body: JSON.stringify(input),
    }) as Promise<ModuleWorkflowItem>,
    update: (
      slug: NativeWorkflowModuleSlug,
      id: string,
      input: { expectedVersion: number; title?: string; summary?: string | null; status?: string; data?: Record<string, string | number | boolean | null> },
    ): Promise<ModuleWorkflowItem> => apiFetch(`/modules/${slug}/work-items/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }) as Promise<ModuleWorkflowItem>,
    delete: (slug: NativeWorkflowModuleSlug, id: string): Promise<{ ok: true }> =>
      apiFetch(`/modules/${slug}/work-items/${encodeURIComponent(id)}`, { method: 'DELETE' }) as Promise<{ ok: true }>,
  },
  ninjaPoolHall: {
    listPracticeSessions: (limit = 8): Promise<NinjaPoolPracticeSessionsResponse> =>
      apiFetch(`/modules/ninja-pool-hall/practice-sessions?limit=${encodeURIComponent(String(limit))}`) as Promise<NinjaPoolPracticeSessionsResponse>,
    startPracticeSession: (): Promise<NinjaPoolPracticeSession> =>
      apiFetch('/modules/ninja-pool-hall/practice-sessions', {
        method: 'POST',
        body: JSON.stringify({}),
      }) as Promise<NinjaPoolPracticeSession>,
    savePracticeShot: (
      id: string,
      input: NinjaPoolPracticeProgressInput,
    ): Promise<NinjaPoolPracticeSession> =>
      apiFetch(`/modules/ninja-pool-hall/practice-sessions/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }) as Promise<NinjaPoolPracticeSession>,
    abandonPracticeSession: (
      id: string,
      expectedVersion: number,
    ): Promise<NinjaPoolPracticeSession> =>
      apiFetch(`/modules/ninja-pool-hall/practice-sessions/${encodeURIComponent(id)}/abandon`, {
        method: 'POST',
        body: JSON.stringify({ expectedVersion }),
      }) as Promise<NinjaPoolPracticeSession>,
    getProfile: (): Promise<NinjaPoolProfileResponse> =>
      apiFetch('/modules/ninja-pool-hall/profile') as Promise<NinjaPoolProfileResponse>,
    saveProfile: (
      input: { expectedVersion: number; displayName: string; preferences: NinjaPoolPreferences },
    ): Promise<NinjaPoolProfile> => apiFetch('/modules/ninja-pool-hall/profile', {
      method: 'PUT',
      body: JSON.stringify(input),
    }) as Promise<NinjaPoolProfile>,
    listMatches: (limit = 20): Promise<{ matches: NinjaPoolMatch[] }> =>
      apiFetch(`/modules/ninja-pool-hall/matches?limit=${encodeURIComponent(String(limit))}`) as Promise<{ matches: NinjaPoolMatch[] }>,
    getMatch: (id: string): Promise<{ match: NinjaPoolMatch; events: Array<Record<string, unknown>> }> =>
      apiFetch(`/modules/ninja-pool-hall/matches/${encodeURIComponent(id)}`) as Promise<any>,
    startMatch: (input: {
      mode: NinjaPoolMatchMode;
      opponentName: string;
      clientStartId: string;
    }): Promise<NinjaPoolMatch> => apiFetch('/modules/ninja-pool-hall/matches', {
      method: 'POST',
      body: JSON.stringify(input),
    }) as Promise<NinjaPoolMatch>,
    saveMatchShot: (id: string, input: NinjaPoolShotInput): Promise<NinjaPoolMatchActionResponse> =>
      apiFetch(`/modules/ninja-pool-hall/matches/${encodeURIComponent(id)}/shots`, {
        method: 'POST',
        body: JSON.stringify(input),
      }) as Promise<NinjaPoolMatchActionResponse>,
    resolveMatchChoice: (
      id: string,
      input: { expectedVersion: number; clientActionId: string; action: 'accept' | 'rerack' },
    ): Promise<NinjaPoolMatchActionResponse> =>
      apiFetch(`/modules/ninja-pool-hall/matches/${encodeURIComponent(id)}/choices`, {
        method: 'POST',
        body: JSON.stringify(input),
      }) as Promise<NinjaPoolMatchActionResponse>,
    abandonMatch: (id: string, expectedVersion: number): Promise<NinjaPoolMatch> =>
      apiFetch(`/modules/ninja-pool-hall/matches/${encodeURIComponent(id)}/abandon`, {
        method: 'POST',
        body: JSON.stringify({ expectedVersion }),
      }) as Promise<NinjaPoolMatch>,
    listOnlineRooms: (): Promise<{ rooms: NinjaPoolOnlineRoom[] }> =>
      apiFetch('/modules/ninja-pool-hall/rooms') as Promise<{ rooms: NinjaPoolOnlineRoom[] }>,
    getOnlineRoom: (id: string): Promise<{ room: NinjaPoolOnlineRoom; events: Array<Record<string, unknown>> }> =>
      apiFetch(`/modules/ninja-pool-hall/rooms/${encodeURIComponent(id)}`) as Promise<{ room: NinjaPoolOnlineRoom; events: Array<Record<string, unknown>> }>,
    hostOnlineRoom: (input: { clientRoomId: string }): Promise<NinjaPoolOnlineRoom> =>
      apiFetch('/modules/ninja-pool-hall/rooms', {
        method: 'POST',
        body: JSON.stringify(input),
      }) as Promise<NinjaPoolOnlineRoom>,
    joinOnlineRoom: (input: { code: string }): Promise<NinjaPoolOnlineRoom> =>
      apiFetch('/modules/ninja-pool-hall/rooms/join', {
        method: 'POST',
        body: JSON.stringify(input),
      }) as Promise<NinjaPoolOnlineRoom>,
  },
  brandforgeos: {
    dashboard: (): Promise<Record<string, any>> =>
      apiFetch('/modules/brandforgeos/dashboard') as Promise<Record<string, any>>,
    workspace: (): Promise<Record<string, any>> =>
      apiFetch('/modules/brandforgeos/workspace') as Promise<Record<string, any>>,
    saveWorkspace: (input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch('/modules/brandforgeos/workspace', { method: 'PUT', body: JSON.stringify(input) }) as Promise<Record<string, any>>,
    listBrands: (): Promise<{ brands: BrandForgeBrand[] }> =>
      apiFetch('/modules/brandforgeos/brands') as Promise<{ brands: BrandForgeBrand[] }>,
    createBrand: (input: Record<string, unknown>): Promise<BrandForgeBrand> =>
      apiFetch('/modules/brandforgeos/brands', { method: 'POST', body: JSON.stringify(input) }) as Promise<BrandForgeBrand>,
    updateBrand: (id: string, input: Record<string, unknown>): Promise<BrandForgeBrand> =>
      apiFetch(`/modules/brandforgeos/brands/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }) as Promise<BrandForgeBrand>,
    saveLogo: (id: string, input: { expectedVersion: number; fileName: string; mimeType: 'image/png' | 'image/jpeg' | 'image/webp'; contentBase64: string; idempotencyKey: string }): Promise<{ brand: BrandForgeBrand; logo: { id: string; fileName: string; mimeType: string; scanStatus: string }; duplicate: boolean; pendingSafetyCheck: boolean }> =>
      apiFetch(`/modules/brandforgeos/brands/${encodeURIComponent(id)}/logo`, { method: 'POST', body: JSON.stringify(input) }) as Promise<{ brand: BrandForgeBrand; logo: { id: string; fileName: string; mimeType: string; scanStatus: string }; duplicate: boolean; pendingSafetyCheck: boolean }>,
    deleteBrand: (id: string): Promise<{ ok: true }> =>
      apiFetch(`/modules/brandforgeos/brands/${encodeURIComponent(id)}`, { method: 'DELETE' }) as Promise<{ ok: true }>,
    listPersonas: (): Promise<{ personas: BrandForgePersona[] }> =>
      apiFetch('/modules/brandforgeos/personas') as Promise<{ personas: BrandForgePersona[] }>,
    createPersona: (input: Record<string, unknown>): Promise<BrandForgePersona> =>
      apiFetch('/modules/brandforgeos/personas', { method: 'POST', body: JSON.stringify(input) }) as Promise<BrandForgePersona>,
    updatePersona: (id: string, input: Record<string, unknown>): Promise<BrandForgePersona> =>
      apiFetch(`/modules/brandforgeos/personas/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }) as Promise<BrandForgePersona>,
    deletePersona: (id: string): Promise<{ ok: true }> =>
      apiFetch(`/modules/brandforgeos/personas/${encodeURIComponent(id)}`, { method: 'DELETE' }) as Promise<{ ok: true }>,
    listCampaigns: (): Promise<{ campaigns: BrandForgeCampaign[] }> =>
      apiFetch('/modules/brandforgeos/campaigns') as Promise<{ campaigns: BrandForgeCampaign[] }>,
    createCampaign: (input: Record<string, unknown>): Promise<BrandForgeCampaign> =>
      apiFetch('/modules/brandforgeos/campaigns', { method: 'POST', body: JSON.stringify(input) }) as Promise<BrandForgeCampaign>,
    updateCampaign: (id: string, input: Record<string, unknown>): Promise<BrandForgeCampaign> =>
      apiFetch(`/modules/brandforgeos/campaigns/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }) as Promise<BrandForgeCampaign>,
    deleteCampaign: (id: string): Promise<{ ok: true }> =>
      apiFetch(`/modules/brandforgeos/campaigns/${encodeURIComponent(id)}`, { method: 'DELETE' }) as Promise<{ ok: true }>,
    addMetric: (id: string, input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch(`/modules/brandforgeos/campaigns/${encodeURIComponent(id)}/metrics`, { method: 'POST', body: JSON.stringify(input) }) as Promise<Record<string, any>>,
    listCopyAssets: (): Promise<{ copyAssets: BrandForgeCopyAsset[] }> =>
      apiFetch('/modules/brandforgeos/copy-assets') as Promise<{ copyAssets: BrandForgeCopyAsset[] }>,
    createCopyAsset: (input: Record<string, unknown>): Promise<BrandForgeCopyAsset> =>
      apiFetch('/modules/brandforgeos/copy-assets', { method: 'POST', body: JSON.stringify(input) }) as Promise<BrandForgeCopyAsset>,
    updateCopyAsset: (id: string, input: Record<string, unknown>): Promise<BrandForgeCopyAsset> =>
      apiFetch(`/modules/brandforgeos/copy-assets/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }) as Promise<BrandForgeCopyAsset>,
    deleteCopyAsset: (id: string): Promise<{ ok: true }> =>
      apiFetch(`/modules/brandforgeos/copy-assets/${encodeURIComponent(id)}`, { method: 'DELETE' }) as Promise<{ ok: true }>,
    listCalendar: (): Promise<{ calendarItems: BrandForgeCalendarItem[] }> =>
      apiFetch('/modules/brandforgeos/calendar-items') as Promise<{ calendarItems: BrandForgeCalendarItem[] }>,
    createCalendar: (input: Record<string, unknown>): Promise<BrandForgeCalendarItem> =>
      apiFetch('/modules/brandforgeos/calendar-items', { method: 'POST', body: JSON.stringify(input) }) as Promise<BrandForgeCalendarItem>,
    updateCalendar: (id: string, input: Record<string, unknown>): Promise<BrandForgeCalendarItem> =>
      apiFetch(`/modules/brandforgeos/calendar-items/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }) as Promise<BrandForgeCalendarItem>,
    recordCalendarPublication: (id: string, input: Record<string, unknown>): Promise<{ calendarItem: BrandForgeCalendarItem; externalPublication: { reference: string; recordedAt: string; performedByOperatorOS: false }; replayed: boolean }> =>
      apiFetch(`/modules/brandforgeos/calendar-items/${encodeURIComponent(id)}/record-publication`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    deleteCalendar: (id: string): Promise<{ ok: true }> =>
      apiFetch(`/modules/brandforgeos/calendar-items/${encodeURIComponent(id)}`, { method: 'DELETE' }) as Promise<{ ok: true }>,
    listGenerations: (): Promise<{ generations: BrandForgeGeneration[]; provider: { name: string; configured: boolean } }> =>
      apiFetch('/modules/brandforgeos/generations') as Promise<any>,
    generate: (input: Record<string, unknown>): Promise<{ generation: BrandForgeGeneration }> =>
      apiFetch('/modules/brandforgeos/generations', { method: 'POST', body: JSON.stringify(input) }) as Promise<{ generation: BrandForgeGeneration }>,
    productContract: (): Promise<Record<string, any>> => apiFetch('/modules/brandforgeos/product-contract') as Promise<any>,
    productOverview: (): Promise<Record<string, any>> => apiFetch('/modules/brandforgeos/product-overview') as Promise<any>,
    listOffers: (): Promise<{ offers: Array<Record<string, any>> }> => apiFetch('/modules/brandforgeos/offers') as Promise<any>,
    createOffer: (input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch('/modules/brandforgeos/offers', {
        method: 'POST',
        body: JSON.stringify(input),
      }) as Promise<any>,
    campaignProduction: (id: string): Promise<Record<string, any>> => apiFetch(`/modules/brandforgeos/campaigns/${encodeURIComponent(id)}/production`) as Promise<any>,
    createCampaignTask: (id: string, input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch(`/modules/brandforgeos/campaigns/${encodeURIComponent(id)}/tasks`, {
        method: 'POST',
        body: JSON.stringify(input),
      }) as Promise<any>,
    updateCampaignTask: (id: string, input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch(`/modules/brandforgeos/campaign-tasks/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }) as Promise<any>,
    createCampaignComment: (id: string, input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch(`/modules/brandforgeos/campaigns/${encodeURIComponent(id)}/comments`, {
        method: 'POST',
        body: JSON.stringify(input),
      }) as Promise<any>,
    createLandingPage: (id: string, input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch(`/modules/brandforgeos/campaigns/${encodeURIComponent(id)}/landing-pages`, {
        method: 'POST',
        body: JSON.stringify(input),
      }) as Promise<any>,
    listWorkflows: (): Promise<{ workflows: Array<Record<string, any>> }> => apiFetch('/modules/brandforgeos/workflows') as Promise<any>,
    createWorkflow: (input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch('/modules/brandforgeos/workflows', {
        method: 'POST',
        body: JSON.stringify(input),
      }) as Promise<any>,
    completeWorkflow: (id: string, generationId: string): Promise<Record<string, any>> =>
      apiFetch(`/modules/brandforgeos/workflows/${encodeURIComponent(id)}/complete`, {
        method: 'POST',
        body: JSON.stringify({ generationId }),
      }) as Promise<any>,
    listTemplates: (): Promise<{ templates: Array<Record<string, any>> }> => apiFetch('/modules/brandforgeos/templates') as Promise<any>,
    createTemplate: (input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch('/modules/brandforgeos/templates', {
        method: 'POST',
        body: JSON.stringify(input),
      }) as Promise<any>,
    useTemplate: (id: string): Promise<Record<string, any>> =>
      apiFetch(`/modules/brandforgeos/templates/${encodeURIComponent(id)}/use`, {
        method: 'POST',
        body: '{}',
      }) as Promise<any>,
    listIntegrations: (): Promise<Record<string, any>> => apiFetch('/modules/brandforgeos/integrations') as Promise<any>,
    connectIntegration: (provider: string, input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch(`/modules/brandforgeos/integrations/${encodeURIComponent(provider)}/connect`, {
        method: 'POST',
        body: JSON.stringify(input),
      }) as Promise<any>,
    disconnectIntegration: (provider: string): Promise<void> =>
      apiFetch(`/modules/brandforgeos/integrations/${encodeURIComponent(provider)}`, {
        method: 'DELETE',
      }) as Promise<void>,
    syncIntegration: (provider: string, idempotencyKey: string): Promise<Record<string, any>> =>
      apiFetch(`/modules/brandforgeos/integrations/${encodeURIComponent(provider)}/sync`, {
        method: 'POST',
        body: JSON.stringify({ idempotencyKey }),
      }) as Promise<any>,
    listRecommendations: (): Promise<Record<string, any>> => apiFetch('/modules/brandforgeos/recommendations') as Promise<any>,
    listLeads: (): Promise<Record<string, any>> => apiFetch('/modules/brandforgeos/leads') as Promise<any>,
    listReports: (): Promise<{ reports: Array<Record<string, any>> }> => apiFetch('/modules/brandforgeos/reports') as Promise<any>,
    createReport: (input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch('/modules/brandforgeos/reports', {
        method: 'POST',
        body: JSON.stringify(input),
      }) as Promise<any>,
    generateReport: (id: string): Promise<Record<string, any>> =>
      apiFetch(`/modules/brandforgeos/reports/${encodeURIComponent(id)}/generate`, {
        method: 'POST',
        body: '{}',
      }) as Promise<any>,
    listExports: (): Promise<{ exports: Array<Record<string, any>> }> => apiFetch('/modules/brandforgeos/exports') as Promise<any>,
    createExport: (input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch('/modules/brandforgeos/exports', {
        method: 'POST',
        body: JSON.stringify(input),
      }) as Promise<any>,
    activity: (): Promise<Record<string, any>> => apiFetch('/modules/brandforgeos/activity') as Promise<any>,
    notifications: (): Promise<Record<string, any>> => apiFetch('/modules/brandforgeos/notifications') as Promise<any>,
    planUsage: (): Promise<Record<string, any>> => apiFetch('/modules/brandforgeos/plan-usage') as Promise<any>,
  },
  snapproofos: {
    dashboard: (): Promise<{ counts: Record<string, number> }> =>
      apiFetch('/modules/snapproofos/dashboard') as Promise<any>,
    listCases: (query = ''): Promise<{ items: SnapProofCase[]; total: number }> =>
      apiFetch(`/modules/snapproofos/cases${query ? `?${query}` : ''}`) as Promise<any>,
    getCase: (id: string): Promise<{
      case: SnapProofCase;
      evidence: SnapProofEvidence[];
      findings: Array<Record<string, any>>;
      comments: Array<Record<string, any>>;
      reports: SnapProofReport[];
      attachments: Array<Record<string, any>>;
    }> => apiFetch(`/modules/snapproofos/cases/${encodeURIComponent(id)}`) as Promise<any>,
    createCase: (input: Record<string, unknown>): Promise<SnapProofCase> =>
      apiFetch('/modules/snapproofos/cases', { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    updateCase: (id: string, input: Record<string, unknown>): Promise<SnapProofCase> =>
      apiFetch(`/modules/snapproofos/cases/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }) as Promise<any>,
    submitCase: (id: string): Promise<SnapProofCase> =>
      apiFetch(`/modules/snapproofos/cases/${encodeURIComponent(id)}/submit`, { method: 'POST', body: '{}' }) as Promise<any>,
    decideCase: (id: string, input: Record<string, unknown>): Promise<SnapProofCase> =>
      apiFetch(`/modules/snapproofos/cases/${encodeURIComponent(id)}/decision`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    archiveCase: (id: string): Promise<SnapProofCase> =>
      apiFetch(`/modules/snapproofos/cases/${encodeURIComponent(id)}/archive`, { method: 'POST', body: '{}' }) as Promise<any>,
    setRetention: (id: string, input: Record<string, unknown>): Promise<SnapProofCase> =>
      apiFetch(`/modules/snapproofos/cases/${encodeURIComponent(id)}/retention`, { method: 'PATCH', body: JSON.stringify(input) }) as Promise<any>,
    listEvidence: (query = ''): Promise<{ items: SnapProofEvidence[]; total: number }> =>
      apiFetch(`/modules/snapproofos/evidence${query ? `?${query}` : ''}`) as Promise<any>,
    createEvidence: (caseId: string, input: Record<string, unknown>): Promise<SnapProofEvidence> =>
      apiFetch(`/modules/snapproofos/cases/${encodeURIComponent(caseId)}/evidence`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    submitEvidence: (id: string): Promise<SnapProofEvidence> =>
      apiFetch(`/modules/snapproofos/evidence/${encodeURIComponent(id)}/submit`, { method: 'POST', body: '{}' }) as Promise<any>,
    decideEvidence: (id: string, input: Record<string, unknown>): Promise<SnapProofEvidence> =>
      apiFetch(`/modules/snapproofos/evidence/${encodeURIComponent(id)}/decision`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    verifyIntegrity: (id: string): Promise<Record<string, any>> =>
      apiFetch(`/modules/snapproofos/evidence/${encodeURIComponent(id)}/integrity`, { method: 'POST', body: '{}' }) as Promise<any>,
    downloadEvidence: (id: string): Promise<Blob> =>
      apiDownload(`/modules/snapproofos/evidence/${encodeURIComponent(id)}/download`),
    createFinding: (caseId: string, input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch(`/modules/snapproofos/cases/${encodeURIComponent(caseId)}/findings`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    createComment: (caseId: string, input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch(`/modules/snapproofos/cases/${encodeURIComponent(caseId)}/comments`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    custody: (caseId: string): Promise<{ events: Array<Record<string, any>> }> =>
      apiFetch(`/modules/snapproofos/cases/${encodeURIComponent(caseId)}/custody`) as Promise<any>,
    listReports: (query = ''): Promise<{ items: SnapProofReport[]; total: number }> =>
      apiFetch(`/modules/snapproofos/reports${query ? `?${query}` : ''}`) as Promise<any>,
    createReport: (caseId: string, title: string): Promise<SnapProofReport> =>
      apiFetch(`/modules/snapproofos/cases/${encodeURIComponent(caseId)}/reports`, { method: 'POST', body: JSON.stringify({ title }) }) as Promise<any>,
    submitReport: (id: string, input: {expectedVersion:number;expectedContentHash:string;requestId:string}): Promise<SnapProofReport & {submissionReceiptId:string;requestId:string;replayed:boolean}> =>
      apiFetch(`/modules/snapproofos/reports/${encodeURIComponent(id)}/submit`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    decideReport: (id: string, input: Record<string, unknown>): Promise<SnapProofReport> =>
      apiFetch(`/modules/snapproofos/reports/${encodeURIComponent(id)}/decision`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    downloadReport: (id: string, format: 'json' | 'csv'): Promise<Blob> =>
      apiDownload(`/modules/snapproofos/reports/${encodeURIComponent(id)}/export?format=${format}`),
    organization: (): Promise<Record<string, any>> => apiFetch('/modules/snapproofos/organization') as Promise<any>,
    billing: (): Promise<Record<string, any>> => apiFetch('/modules/snapproofos/billing') as Promise<any>,
    team: (): Promise<Record<string, any>> => apiFetch('/modules/snapproofos/team') as Promise<any>,
    activity: (): Promise<Record<string, any>> => apiFetch('/modules/snapproofos/activity?limit=50') as Promise<any>,
    customers: (search = ''): Promise<{ customers: Array<Record<string, any>> }> =>
      apiFetch(`/modules/snapproofos/customers${search ? `?search=${encodeURIComponent(search)}` : ''}`) as Promise<any>,
    createCustomer: (input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch('/modules/snapproofos/customers', { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    archiveCustomer: (id: string): Promise<Record<string, any>> =>
      apiFetch(`/modules/snapproofos/customers/${encodeURIComponent(id)}`, { method: 'DELETE' }) as Promise<any>,
    customer: (id: string): Promise<Record<string, any>> => apiFetch(`/modules/snapproofos/customers/${encodeURIComponent(id)}`) as Promise<any>,
    jobs: (query = ''): Promise<{ jobs: Array<Record<string, any>> }> =>
      apiFetch(`/modules/snapproofos/jobs${query ? `?${query}` : ''}`) as Promise<any>,
    job: (id: string): Promise<Record<string, any>> => apiFetch(`/modules/snapproofos/jobs/${encodeURIComponent(id)}`) as Promise<any>,
    createJob: (input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch('/modules/snapproofos/jobs', { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    updateJob: (id: string, input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch(`/modules/snapproofos/jobs/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }) as Promise<any>,
    createJobFinding: (id: string, input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch(`/modules/snapproofos/jobs/${encodeURIComponent(id)}/findings`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    reviewFindingResolution:(id:string,input:Record<string,unknown>):Promise<Record<string,any>>=>apiFetch(`/modules/snapproofos/findings/${encodeURIComponent(id)}/review-resolution`,{method:'POST',cache:'no-store',body:JSON.stringify(input)}) as Promise<any>,
    createJobNote: (id: string, input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch(`/modules/snapproofos/jobs/${encodeURIComponent(id)}/notes`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    downloadVoiceNote: (id: string): Promise<Blob> =>
      apiDownload(`/modules/snapproofos/notes/${encodeURIComponent(id)}/audio`),
    createPart: (id: string, input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch(`/modules/snapproofos/jobs/${encodeURIComponent(id)}/parts`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    createLabor: (id: string, input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch(`/modules/snapproofos/jobs/${encodeURIComponent(id)}/labor`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    uploadJobFile: (id: string, input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch(`/modules/snapproofos/jobs/${encodeURIComponent(id)}/files`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    updateJobFile: (id: string, input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch(`/modules/snapproofos/files/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }) as Promise<any>,
    deleteJobFile: (id: string): Promise<void> =>
      apiFetch(`/modules/snapproofos/files/${encodeURIComponent(id)}`, { method: 'DELETE' }) as Promise<any>,
    downloadJobFile: (id: string): Promise<Blob> =>
      apiDownload(`/modules/snapproofos/files/${encodeURIComponent(id)}/download`),
    templates: (): Promise<{ templates: Array<Record<string, any>> }> => apiFetch('/modules/snapproofos/templates') as Promise<any>,
    createTemplate: (input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch('/modules/snapproofos/templates', { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    guideReadiness:(id:string):Promise<Record<string,any>>=>apiFetch(`/modules/snapproofos/jobs/${encodeURIComponent(id)}/guide-readiness`,{cache:'no-store'}) as Promise<any>,
    completeReviewedGuide:(id:string,input:Record<string,unknown>):Promise<Record<string,any>>=>apiFetch(`/modules/snapproofos/jobs/${encodeURIComponent(id)}/guide-readiness`,{method:'POST',cache:'no-store',body:JSON.stringify(input)}) as Promise<any>,
    updateTemplate: (id:string,input:Record<string,unknown>):Promise<Record<string,any>> =>
      apiFetch(`/modules/snapproofos/templates/${encodeURIComponent(id)}`,{method:'PATCH',body:JSON.stringify(input)}) as Promise<any>,
    applyTemplate: (id: string, templateId: string, expectedVersion?: number,expectedTemplateVersion?:number): Promise<Record<string, any>> =>
      apiFetch(`/modules/snapproofos/jobs/${encodeURIComponent(id)}/apply-template`, { method: 'POST', body: JSON.stringify({ templateId, expectedVersion, expectedTemplateVersion }) }) as Promise<any>,
    branding: (): Promise<Record<string, any>> => apiFetch('/modules/snapproofos/branding') as Promise<any>,
    updateBranding: (input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch('/modules/snapproofos/branding', { method: 'PATCH', body: JSON.stringify(input) }) as Promise<any>,
    uploadBrandingLogo: (input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch('/modules/snapproofos/branding/logo', { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    downloadBrandingLogo: (): Promise<Blob> => apiDownload('/modules/snapproofos/branding/logo'),
    generateReport: (input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch('/modules/snapproofos/reports/generate', { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    createReportExport: (id: string, format: 'pdf' | 'docx'): Promise<Record<string, any>> =>
      apiFetch(`/modules/snapproofos/reports/${encodeURIComponent(id)}/exports`, { method: 'POST', body: JSON.stringify({ format }) }) as Promise<any>,
    listExports: (): Promise<{ exports: Array<Record<string, any>> }> => apiFetch('/modules/snapproofos/exports') as Promise<any>,
    downloadExport: (id: string): Promise<Blob> => apiDownload(`/modules/snapproofos/exports/${encodeURIComponent(id)}/download`),
    shareLinks: (id: string): Promise<Record<string, any>> => apiFetch(`/modules/snapproofos/reports/${encodeURIComponent(id)}/share-links`) as Promise<any>,
    createShareLink: (id: string, input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch(`/modules/snapproofos/reports/${encodeURIComponent(id)}/share-links`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    revokeShareLink: (id: string): Promise<Record<string, any>> => apiFetch(`/modules/snapproofos/share-links/${encodeURIComponent(id)}`, { method: 'DELETE' }) as Promise<any>,
  },
  faultlinelab: {
    policy: (): Promise<Record<string, any>> =>
      apiFetch('/modules/faultlinelab/policy') as Promise<Record<string, any>>,
    listChallenges: (
      includeDrafts = false,
      filters: { search?: string; category?: string; difficulty?: string; sort?: string } = {},
    ): Promise<FaultlineCatalogResponse> => {
      const query = new URLSearchParams();
      if (includeDrafts) query.set('includeDrafts', 'true');
      if (filters.search) query.set('search', filters.search);
      if (filters.category) query.set('category', filters.category);
      if (filters.difficulty) query.set('difficulty', filters.difficulty);
      if (filters.sort) query.set('sort', filters.sort);
      const suffix = query.size ? `?${query}` : '';
      return apiFetch(`/modules/faultlinelab/challenges${suffix}`) as Promise<FaultlineCatalogResponse>;
    },
    getChallenge: (id: string): Promise<{ challenge: FaultlineChallengeSummary; content: FaultlineChallengeContent; contentHash: string }> =>
      apiFetch(`/modules/faultlinelab/challenges/${encodeURIComponent(id)}`) as Promise<any>,
    getAuthoringChallenge: (id: string): Promise<{ challenge: FaultlineChallengeSummary; content: Record<string, any>; versions: Array<Record<string, any>> }> =>
      apiFetch(`/modules/faultlinelab/authoring/challenges/${encodeURIComponent(id)}`) as Promise<any>,
    createChallenge: (input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch('/modules/faultlinelab/authoring/challenges', { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    updateChallenge: (id: string, input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch(`/modules/faultlinelab/authoring/challenges/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }) as Promise<any>,
    publishChallenge: (id: string, expectedVersion: number, versionNumber?: number): Promise<Record<string, any>> =>
      apiFetch(`/modules/faultlinelab/authoring/challenges/${encodeURIComponent(id)}/publish`, { method: 'POST', body: JSON.stringify({ expectedVersion, versionNumber }) }) as Promise<any>,
    retireChallenge: (id: string, expectedVersion: number): Promise<Record<string, any>> =>
      apiFetch(`/modules/faultlinelab/authoring/challenges/${encodeURIComponent(id)}/retire`, { method: 'POST', body: JSON.stringify({ expectedVersion }) }) as Promise<any>,
    exportChallenge: (id: string): Promise<Record<string, any>> =>
      apiFetch(`/modules/faultlinelab/authoring/challenges/${encodeURIComponent(id)}/export`) as Promise<any>,
    validateChallenge: (content: Record<string, unknown>): Promise<{ valid: boolean; validation: Record<string, any>; contentHash: string }> =>
      apiFetch('/modules/faultlinelab/authoring/validate', { method: 'POST', body: JSON.stringify({ content }) }) as Promise<any>,
    listChallengeAttachments: (id: string): Promise<{ attachments: Array<Record<string, any>> }> =>
      apiFetch(`/modules/faultlinelab/authoring/challenges/${encodeURIComponent(id)}/attachments`) as Promise<any>,
    uploadChallengeAttachment: (id: string, input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch(`/modules/faultlinelab/authoring/challenges/${encodeURIComponent(id)}/attachments`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    daily: (): Promise<Record<string, any>> => apiFetch('/modules/faultlinelab/daily') as Promise<any>,
    listSessions: (): Promise<{ sessions: FaultlineSessionBundle['session'][]; total: number }> =>
      apiFetch('/modules/faultlinelab/sessions') as Promise<any>,
    getSession: (id: string): Promise<FaultlineSessionBundle> =>
      apiFetch(`/modules/faultlinelab/sessions/${encodeURIComponent(id)}`) as Promise<FaultlineSessionBundle>,
    startSession: (input: Record<string, unknown>): Promise<FaultlineSessionBundle> =>
      apiFetch('/modules/faultlinelab/sessions', { method: 'POST', body: JSON.stringify(input) }) as Promise<FaultlineSessionBundle>,
    addAction: (id: string, input: Record<string, unknown>): Promise<FaultlineSessionBundle> =>
      apiFetch(`/modules/faultlinelab/sessions/${encodeURIComponent(id)}/actions`, { method: 'POST', body: JSON.stringify(input) }) as Promise<FaultlineSessionBundle>,
    submit: (id: string, input: Record<string, unknown>): Promise<FaultlineSessionBundle> =>
      apiFetch(`/modules/faultlinelab/sessions/${encodeURIComponent(id)}/submit`, { method: 'POST', body: JSON.stringify(input) }) as Promise<FaultlineSessionBundle>,
    abandon: (id: string, expectedVersion: number): Promise<Record<string, any>> =>
      apiFetch(`/modules/faultlinelab/sessions/${encodeURIComponent(id)}/abandon`, { method: 'POST', body: JSON.stringify({ expectedVersion }) }) as Promise<any>,
    progress: (): Promise<Record<string, any>> => apiFetch('/modules/faultlinelab/progress') as Promise<any>,
    listAssignments: (tenantScope = false): Promise<{ assignments: FaultlineAssignment[]; total: number }> =>
      apiFetch('/modules/faultlinelab/assignments'+(tenantScope?'?scope=tenant':'')) as Promise<any>,
    listMembers: (): Promise<{ members: Array<{ id: string; name: string; email: string; role: string }>; total: number }> =>
      apiFetch('/modules/faultlinelab/members') as Promise<any>,
    createAssignment: (input: Record<string, unknown>): Promise<{ assignment: FaultlineAssignment }> =>
      apiFetch('/modules/faultlinelab/assignments', { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    cancelAssignment: (id: string, expectedVersion: number): Promise<{ assignment: FaultlineAssignment }> =>
      apiFetch(`/modules/faultlinelab/assignments/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ expectedVersion, status: 'canceled' }) }) as Promise<any>,
    analytics: (): Promise<Record<string, any>> => apiFetch('/modules/faultlinelab/analytics') as Promise<any>,
    listSessionAttachments: (id: string): Promise<{ attachments: Array<Record<string, any>> }> =>
      apiFetch(`/modules/faultlinelab/sessions/${encodeURIComponent(id)}/attachments`) as Promise<any>,
    uploadSessionAttachment: (id: string, input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch(`/modules/faultlinelab/sessions/${encodeURIComponent(id)}/attachments`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    downloadAttempts: (): Promise<Blob> => apiDownload('/modules/faultlinelab/exports/attempts.csv'),
  },
  torqueshed: {
    dashboard: (): Promise<TorqueShedDashboard> => apiFetch('/modules/torqueshed/dashboard') as Promise<TorqueShedDashboard>,
    listVehicles: (query = ''): Promise<{ vehicles: TorqueShedVehicle[]; pagination: { total: number } }> => apiFetch(`/modules/torqueshed/vehicles${query ? `?${query}` : ''}`) as Promise<any>,
    getVehicle: (id: string): Promise<Record<string, any>> => apiFetch(`/modules/torqueshed/vehicles/${encodeURIComponent(id)}`) as Promise<any>,
    createVehicle: (input: Record<string, unknown>): Promise<TorqueShedVehicle> => apiFetch('/modules/torqueshed/vehicles', { method: 'POST', body: JSON.stringify(input) }) as Promise<TorqueShedVehicle>,
    updateVehicle: (id: string, input: Record<string, unknown>): Promise<TorqueShedVehicle> => apiFetch(`/modules/torqueshed/vehicles/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }) as Promise<TorqueShedVehicle>,
    addMileage: (id: string, input: Record<string, unknown>, key: string): Promise<Record<string, any>> => apiFetch(`/modules/torqueshed/vehicles/${encodeURIComponent(id)}/mileage-events`, { method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify(input) }) as Promise<any>,
    changeServiceSchedule:(tenant:string,vehicle:string,service:string,command:string,input:import('../components/module-shells/TorqueShedServiceSchedule').WorkshopScheduleInput)=>apiFetch('/modules/torqueshed/vehicles/'+encodeURIComponent(vehicle)+'/service-records/'+encodeURIComponent(service)+'/schedule/'+encodeURIComponent(command),{method:'PUT',headers:{'X-Tenant-Id':tenant},body:JSON.stringify(input)}) as Promise<import('../components/module-shells/TorqueShedServiceSchedule').WorkshopScheduleReceipt>,
    buildCostEvidence:(tenant:string,build:string)=>apiFetch('/modules/torqueshed/builds/'+encodeURIComponent(build)+'/service-cost-evidence',{headers:{'X-Tenant-Id':tenant}}) as Promise<import('../components/module-shells/TorqueShedBuildCostEvidence').BuildServiceCostView>,
    linkBuildCostEvidence:(tenant:string,build:string,command:string,input:import('../components/module-shells/TorqueShedBuildCostEvidence').BuildServiceCostInput)=>apiFetch('/modules/torqueshed/builds/'+encodeURIComponent(build)+'/service-cost-evidence/'+encodeURIComponent(command),{method:'PUT',headers:{'X-Tenant-Id':tenant},body:JSON.stringify(input)}) as Promise<import('../components/module-shells/TorqueShedBuildCostEvidence').BuildServiceCostReceipt>,
    closePlannedService:(vehicle:string,service:string,command:string,input:import('../components/module-shells/TorqueShedPlannedService').CloseServiceInput)=>apiFetch('/modules/torqueshed/vehicles/'+encodeURIComponent(vehicle)+'/service-records/'+encodeURIComponent(service)+'/closeout/'+encodeURIComponent(command),{method:'PUT',body:JSON.stringify(input)}) as Promise<import('../components/module-shells/TorqueShedPlannedService').CloseServiceReceipt>,
    serviceCostCorrections:(vehicle:string,service:string)=>apiFetch('/modules/torqueshed/vehicles/'+encodeURIComponent(vehicle)+'/service-records/'+encodeURIComponent(service)+'/cost-corrections') as Promise<{vehicleId:string;serviceId:string;corrections:import('../components/module-shells/TorqueShedServiceCostCorrection').CorrectionReceipt[]}>,
    correctServiceCost:(vehicle:string,service:string,command:string,input:import('../components/module-shells/TorqueShedServiceCostCorrection').CorrectionInput)=>apiFetch('/modules/torqueshed/vehicles/'+encodeURIComponent(vehicle)+'/service-records/'+encodeURIComponent(service)+'/cost-corrections/'+encodeURIComponent(command),{method:'PUT',body:JSON.stringify(input)}) as Promise<import('../components/module-shells/TorqueShedServiceCostCorrection').CorrectionReceipt>,
    serviceParts:(vehicle:string,service:string)=>apiFetch('/modules/torqueshed/vehicles/'+encodeURIComponent(vehicle)+'/service-records/'+encodeURIComponent(service)+'/parts') as Promise<{vehicleId:string;serviceId:string;parts:import('../components/module-shells/TorqueShedServiceHistory').NativePart[]}>,
    addServiceRecord: (id: string, input: Record<string, unknown>, key: string): Promise<Record<string, any>> => apiFetch(`/modules/torqueshed/vehicles/${encodeURIComponent(id)}/service-records`, { method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify(input) }) as Promise<any>,
    listBuilds: (): Promise<{ builds: Array<Record<string, any>> }> => apiFetch('/modules/torqueshed/builds?limit=100') as Promise<any>,
    getBuild: (id: string): Promise<Record<string, any>> => apiFetch(`/modules/torqueshed/builds/${encodeURIComponent(id)}`) as Promise<any>,
    updateBuild:(id:string,input:{expectedVersion:number;title?:string;description?:string;budgetMinor?:number|null;status?:string})=>apiFetch('/modules/torqueshed/builds/'+encodeURIComponent(id),{method:'PATCH',body:JSON.stringify(input)}) as Promise<Record<string,any>>,
    createBuild: (input: Record<string, unknown>): Promise<Record<string, any>> => apiFetch('/modules/torqueshed/builds', { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    addBuildStage: (id: string, input: Record<string, unknown>): Promise<Record<string, any>> => apiFetch(`/modules/torqueshed/builds/${encodeURIComponent(id)}/stages`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    updateBuildTask:(id:string,input:{expectedVersion:number;status?:string;title?:string;notes?:string;dueAt?:string|null;costMinor?:number|null;stageId?:string|null})=>apiFetch('/modules/torqueshed/build-tasks/'+encodeURIComponent(id),{method:'PATCH',body:JSON.stringify(input)}) as Promise<Record<string,any>>,
    updateBuildStageSequence:(id:string,input:{expectedBuildVersion:number;stages:{id:string;version:number}[]})=>apiFetch('/modules/torqueshed/builds/'+encodeURIComponent(id)+'/stage-sequence',{method:'PUT',body:JSON.stringify(input)}) as Promise<{buildId:string;buildVersion:number;stages:Record<string,any>[]}>,
    updateBuildStage:(id:string,input:{expectedVersion:number;status:string})=>apiFetch('/modules/torqueshed/build-stages/'+encodeURIComponent(id),{method:'PATCH',body:JSON.stringify(input)}) as Promise<Record<string,any>>,
    addBuildTask: (id: string, input: Record<string, unknown>): Promise<Record<string, any>> => apiFetch(`/modules/torqueshed/builds/${encodeURIComponent(id)}/tasks`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    listReminders: (): Promise<{ reminders: Array<Record<string, any>> }> => apiFetch('/modules/torqueshed/reminders') as Promise<any>,
    diagnosticServicePlan:(tenant:string,vehicle:string,diagnostic:string)=>apiFetch('/modules/torqueshed/vehicles/'+encodeURIComponent(vehicle)+'/diagnostics/'+encodeURIComponent(diagnostic)+'/service-plan',{headers:{'X-Tenant-Id':tenant}}) as Promise<import('../components/module-shells/TorqueShedDiagnosticServicePlan').DiagnosticServicePlanView>,
    scheduleDiagnosticService:(tenant:string,vehicle:string,diagnostic:string,command:string,input:import('../components/module-shells/TorqueShedDiagnosticServicePlan').DiagnosticServicePlanInput)=>apiFetch('/modules/torqueshed/vehicles/'+encodeURIComponent(vehicle)+'/diagnostics/'+encodeURIComponent(diagnostic)+'/service-plan/'+encodeURIComponent(command),{method:'PUT',headers:{'X-Tenant-Id':tenant},body:JSON.stringify(input)}) as Promise<import('../components/module-shells/TorqueShedDiagnosticServicePlan').DiagnosticServicePlanReceipt>,
    reminderServicePlan:(tenant:string,vehicle:string,reminder:string)=>apiFetch('/modules/torqueshed/vehicles/'+encodeURIComponent(vehicle)+'/reminders/'+encodeURIComponent(reminder)+'/service-plan',{headers:{'X-Tenant-Id':tenant}}) as Promise<import('../components/module-shells/TorqueShedReminderServicePlan').ServicePlanView>,
    scheduleReminderService:(tenant:string,vehicle:string,reminder:string,command:string,input:import('../components/module-shells/TorqueShedReminderServicePlan').ServicePlanInput)=>apiFetch('/modules/torqueshed/vehicles/'+encodeURIComponent(vehicle)+'/reminders/'+encodeURIComponent(reminder)+'/service-plan/'+encodeURIComponent(command),{method:'PUT',headers:{'X-Tenant-Id':tenant},body:JSON.stringify(input)}) as Promise<import('../components/module-shells/TorqueShedReminderServicePlan').ServicePlanReceipt>,
    planReminder:(tenant:string,vehicle:string,command:string,input:import('../components/module-shells/TorqueShedMaintenanceDesk').PlanInput):Promise<import('../components/module-shells/TorqueShedMaintenanceDesk').PlanReceipt>=>apiFetch('/modules/torqueshed/vehicles/'+encodeURIComponent(vehicle)+'/reminder-plans/'+encodeURIComponent(command),{method:'PUT',headers:{'X-Tenant-Id':tenant},body:JSON.stringify(input)}) as Promise<import('../components/module-shells/TorqueShedMaintenanceDesk').PlanReceipt>,
    reviseReminder:(tenant:string,vehicle:string,reminder:string,command:string,input:import('../components/module-shells/TorqueShedMaintenanceDesk').RescheduleInput):Promise<import('../components/module-shells/TorqueShedMaintenanceDesk').RescheduleReceipt>=>apiFetch('/modules/torqueshed/vehicles/'+encodeURIComponent(vehicle)+'/reminders/'+encodeURIComponent(reminder)+'/reschedule/'+encodeURIComponent(command),{method:'PUT',headers:{'X-Tenant-Id':tenant},body:JSON.stringify(input)}) as Promise<import('../components/module-shells/TorqueShedMaintenanceDesk').RescheduleReceipt>,
    completeReminder:(tenant:string,vehicle:string,reminder:string,command:string,input:import('../components/module-shells/TorqueShedMaintenanceDesk').CompletionInput):Promise<import('../components/module-shells/TorqueShedMaintenanceDesk').CompletionReceipt>=>apiFetch('/modules/torqueshed/vehicles/'+encodeURIComponent(vehicle)+'/reminders/'+encodeURIComponent(reminder)+'/complete/'+encodeURIComponent(command),{method:'PUT',headers:{'X-Tenant-Id':tenant},body:JSON.stringify(input)}) as Promise<import('../components/module-shells/TorqueShedMaintenanceDesk').CompletionReceipt>,
    createReminder: (vehicleId: string, input: Record<string, unknown>): Promise<Record<string, any>> => apiFetch(`/modules/torqueshed/vehicles/${encodeURIComponent(vehicleId)}/reminders`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    listDiagnostics: (query = ''): Promise<{ diagnostics: TorqueShedDiagnostic[]; pagination: { total: number } }> => apiFetch(`/modules/torqueshed/diagnostics${query ? `?${query}` : ''}`) as Promise<any>,
    getDiagnostic: (id: string): Promise<Record<string, any>> => apiFetch(`/modules/torqueshed/diagnostics/${encodeURIComponent(id)}`) as Promise<any>,
    createDiagnostic: (input: Record<string, unknown>): Promise<TorqueShedDiagnostic> => apiFetch('/modules/torqueshed/diagnostics', { method: 'POST', body: JSON.stringify(input) }) as Promise<TorqueShedDiagnostic>,
    updateDiagnostic: (id: string, input: Record<string, unknown>): Promise<TorqueShedDiagnostic> => apiFetch(`/modules/torqueshed/diagnostics/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }) as Promise<TorqueShedDiagnostic>,
    observeTroubleCode:(id:string,source:string,command:string,input:import('../components/module-shells/TorqueShedCodeObservation').ObservationInput):Promise<import('../components/module-shells/TorqueShedCodeObservation').ObservationReceipt>=>apiFetch('/modules/torqueshed/diagnostics/'+encodeURIComponent(id)+'/trouble-codes/'+encodeURIComponent(source)+'/observations/'+encodeURIComponent(command),{method:'PUT',body:JSON.stringify(input)}) as Promise<import('../components/module-shells/TorqueShedCodeObservation').ObservationReceipt>,
    addTroubleCode: (id: string, input: Record<string, unknown>): Promise<Record<string, any>> => apiFetch(`/modules/torqueshed/diagnostics/${encodeURIComponent(id)}/trouble-codes`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    addDiagnosticEntry: (id: string, input: Record<string, unknown>, key: string): Promise<Record<string, any>> => apiFetch(`/modules/torqueshed/diagnostics/${encodeURIComponent(id)}/entries`, { method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify(input) }) as Promise<any>,
    listTemplates: (): Promise<{ templates: Array<Record<string, any>> }> => apiFetch('/modules/torqueshed/diagnostic-templates') as Promise<any>,
    createTemplate: (input: Record<string, unknown>): Promise<Record<string, any>> => apiFetch('/modules/torqueshed/diagnostic-templates', { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    listVendors: (): Promise<{ vendors: Array<Record<string, any>> }> => apiFetch('/modules/torqueshed/vendors') as Promise<any>,
    createVendor: (input: Record<string, unknown>): Promise<Record<string, any>> => apiFetch('/modules/torqueshed/vendors', { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    uploadAttachment: (objectType: 'vehicles' | 'builds' | 'diagnostics', id: string, input: Record<string, unknown>): Promise<Record<string, any>> => apiFetch(`/modules/torqueshed/${objectType}/${encodeURIComponent(id)}/attachments`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    getSocialPolicy: (): Promise<Record<string, any>> => apiFetch('/modules/torqueshed/social/policy') as Promise<any>,
    listMarketplaceCategories: (): Promise<{ categories: Array<{ id: string; slug: string; name: string }> }> => apiFetch('/modules/torqueshed/marketplace/categories') as Promise<any>,
    listMarketplace: (query = ''): Promise<{ listings: TorqueShedMarketplaceListing[]; pagination: { limit: number; offset: number } }> => apiFetch(`/modules/torqueshed/marketplace/listings${query ? `?${query}` : ''}`) as Promise<any>,
    getMarketplaceListing: (id: string): Promise<{ listing: TorqueShedMarketplaceListing; media: Array<Record<string, any>>; transactionPolicy: string }> => apiFetch(`/modules/torqueshed/marketplace/listings/${encodeURIComponent(id)}`) as Promise<any>,
    createMarketplaceListing: (input: Record<string, unknown>): Promise<TorqueShedMarketplaceListing> => apiFetch('/modules/torqueshed/marketplace/listings', { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    updateMarketplaceListing: (id: string, input: Record<string, unknown>): Promise<TorqueShedMarketplaceListing> => apiFetch(`/modules/torqueshed/marketplace/listings/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(input) }) as Promise<any>,
    publishMarketplaceListing: (id: string, expectedVersion: number): Promise<TorqueShedMarketplaceListing> => apiFetch(`/modules/torqueshed/marketplace/listings/${encodeURIComponent(id)}/publish`, { method: 'POST', body: JSON.stringify({ expectedVersion }) }) as Promise<any>,
    renewMarketplaceListing: (id: string, expectedVersion: number): Promise<TorqueShedMarketplaceListing> => apiFetch(`/modules/torqueshed/marketplace/listings/${encodeURIComponent(id)}/renew`, { method: 'POST', body: JSON.stringify({ expectedVersion }) }) as Promise<any>,
    setMarketplaceListingStatus: (id: string, status: 'sold' | 'archived', expectedVersion: number): Promise<TorqueShedMarketplaceListing> => apiFetch(`/modules/torqueshed/marketplace/listings/${encodeURIComponent(id)}/status`, { method: 'POST', body: JSON.stringify({ status, expectedVersion }) }) as Promise<any>,
    setMarketplaceFavorite: (id: string, favorited: boolean): Promise<{ favorited: boolean }> => apiFetch(`/modules/torqueshed/marketplace/listings/${encodeURIComponent(id)}/favorite`, { method: favorited ? 'PUT' : 'DELETE' }) as Promise<any>,
    contactMarketplaceSeller: (id: string, body: string): Promise<Record<string, any>> => apiFetch(`/modules/torqueshed/marketplace/listings/${encodeURIComponent(id)}/contact`, { method: 'POST', body: JSON.stringify({ body }) }) as Promise<any>,
    reportMarketplaceListing: (id: string, input: Record<string, unknown>): Promise<Record<string, any>> => apiFetch(`/modules/torqueshed/marketplace/listings/${encodeURIComponent(id)}/report`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    listMarketplaceConversations: (): Promise<{ conversations: Array<Record<string, any>> }> => apiFetch('/modules/torqueshed/marketplace/conversations') as Promise<any>,
    getMarketplaceConversation: (id: string): Promise<{ conversation: Record<string, any>; messages: Array<Record<string, any>> }> => apiFetch(`/modules/torqueshed/marketplace/conversations/${encodeURIComponent(id)}/messages`) as Promise<any>,
    sendMarketplaceMessage: (id: string, body: string): Promise<Record<string, any>> => apiFetch(`/modules/torqueshed/marketplace/conversations/${encodeURIComponent(id)}/messages`, { method: 'POST', body: JSON.stringify({ body }) }) as Promise<any>,
    listCommunityTopics: (): Promise<{ topics: Array<{ id: string; slug: string; name: string }> }> => apiFetch('/modules/torqueshed/community/topics') as Promise<any>,
    getCommunityProfile: (): Promise<{ viewerUserId: string; profile: Record<string, any> | null; preferences: Record<string, any> }> => apiFetch('/modules/torqueshed/community/profile/me') as Promise<any>,
    saveCommunityProfile: (input: Record<string, unknown>): Promise<Record<string, any>> => apiFetch('/modules/torqueshed/community/profile/me', { method: 'PUT', body: JSON.stringify(input) }) as Promise<any>,
    saveCommunityPreferences: (input: Record<string, unknown>): Promise<Record<string, any>> => apiFetch('/modules/torqueshed/community/preferences', { method: 'PUT', body: JSON.stringify(input) }) as Promise<any>,
    setCommunityFollow: (userId: string, following: boolean): Promise<Record<string, any>> => apiFetch(`/modules/torqueshed/community/follows/${encodeURIComponent(userId)}`, { method: following ? 'PUT' : 'DELETE' }) as Promise<any>,
    setCommunityBlock: (userId: string, blocked: boolean): Promise<Record<string, any>> => apiFetch(`/modules/torqueshed/community/blocks/${encodeURIComponent(userId)}`, { method: blocked ? 'PUT' : 'DELETE' }) as Promise<any>,
    listCommunityPosts: (query = ''): Promise<{ posts: TorqueShedCommunityPost[]; pagination: { limit: number; offset: number } }> => apiFetch(`/modules/torqueshed/community/posts${query ? `?${query}` : ''}`) as Promise<any>,
    getCommunityPost: (id: string): Promise<{ post: TorqueShedCommunityPost; comments: TorqueShedCommunityComment[]; tags: Array<Record<string, any>>; media: Array<Record<string, any>> }> => apiFetch(`/modules/torqueshed/community/posts/${encodeURIComponent(id)}`) as Promise<any>,
    createCommunityPost: (input: Record<string, unknown>): Promise<TorqueShedCommunityPost> => apiFetch('/modules/torqueshed/community/posts', { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    updateCommunityPost: (id: string, input: Record<string, unknown>): Promise<TorqueShedCommunityPost> => apiFetch(`/modules/torqueshed/community/posts/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(input) }) as Promise<any>,
    publishCommunityPost: (id: string, expectedVersion: number): Promise<TorqueShedCommunityPost> => apiFetch(`/modules/torqueshed/community/posts/${encodeURIComponent(id)}/publish`, { method: 'POST', body: JSON.stringify({ expectedVersion }) }) as Promise<any>,
    archiveCommunityPost: (id: string, expectedVersion: number): Promise<{ archived: boolean }> => apiFetch(`/modules/torqueshed/community/posts/${encodeURIComponent(id)}`, { method: 'DELETE', body: JSON.stringify({ expectedVersion }) }) as Promise<any>,
    addCommunityComment: (id: string, input: Record<string, unknown>): Promise<TorqueShedCommunityComment> => apiFetch(`/modules/torqueshed/community/posts/${encodeURIComponent(id)}/comments`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    updateCommunityComment: (id: string, input: Record<string, unknown>): Promise<TorqueShedCommunityComment> => apiFetch(`/modules/torqueshed/community/comments/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(input) }) as Promise<any>,
    archiveCommunityComment: (id: string, expectedVersion: number): Promise<{ archived: boolean }> => apiFetch(`/modules/torqueshed/community/comments/${encodeURIComponent(id)}`, { method: 'DELETE', body: JSON.stringify({ expectedVersion }) }) as Promise<any>,
    setCommunityPostReaction: (id: string, reaction: 'like' | 'helpful' | 'insightful'): Promise<{ reaction: string }> => apiFetch(`/modules/torqueshed/community/posts/${encodeURIComponent(id)}/reaction`, { method: 'PUT', body: JSON.stringify({ reaction }) }) as Promise<any>,
    clearCommunityPostReaction: (id: string): Promise<{ reaction: null }> => apiFetch(`/modules/torqueshed/community/posts/${encodeURIComponent(id)}/reaction`, { method: 'DELETE' }) as Promise<any>,
    setCommunityCommentReaction: (id: string, reaction: 'like' | 'helpful' | 'insightful'): Promise<{ reaction: string }> => apiFetch(`/modules/torqueshed/community/comments/${encodeURIComponent(id)}/reaction`, { method: 'PUT', body: JSON.stringify({ reaction }) }) as Promise<any>,
    reportCommunityComment: (id: string, input: Record<string, unknown>): Promise<Record<string, any>> => apiFetch(`/modules/torqueshed/community/comments/${encodeURIComponent(id)}/report`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    reportCommunityPost: (id: string, input: Record<string, unknown>): Promise<Record<string, any>> => apiFetch(`/modules/torqueshed/community/posts/${encodeURIComponent(id)}/report`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    uploadSocialMedia: (objectType: 'marketplace_listing' | 'community_post', id: string, input: Record<string, unknown>): Promise<Record<string, any>> => apiFetch(`/modules/torqueshed/social/media/${objectType}/${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    listModerationReports: (status = 'open'): Promise<{ reports: Array<Record<string, any>> }> => apiFetch(`/modules/torqueshed/moderation/reports?status=${encodeURIComponent(status)}`) as Promise<any>,
    moderateSocialReport: (id: string, input: Record<string, unknown>): Promise<Record<string, any>> => apiFetch(`/modules/torqueshed/moderation/reports/${encodeURIComponent(id)}/action`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    getBuildWorkspace: (id: string): Promise<{ build: Record<string, any>; stages: Array<Record<string, any>>; tasks: Array<Record<string, any>>; journal: Array<Record<string, any>>; parts: Array<Record<string, any>> }> =>
      apiFetch(`/modules/torqueshed/builds/${encodeURIComponent(id)}/workspace`) as Promise<any>,
    addBuildJournalEntry: (id: string, input: Record<string, unknown>): Promise<{ entry: Record<string, any> }> =>
      apiFetch(`/modules/torqueshed/builds/${encodeURIComponent(id)}/journal`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    addBuildPart: (id: string, input: Record<string, unknown>): Promise<{ part: Record<string, any> }> =>
      apiFetch(`/modules/torqueshed/builds/${encodeURIComponent(id)}/parts`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    updateBuildPart: (id: string, input: Record<string, unknown>): Promise<{ part: Record<string, any> }> =>
      apiFetch(`/modules/torqueshed/build-parts/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }) as Promise<any>,
    listLiveBays: (): Promise<{ bays: Array<Record<string, any>> }> => apiFetch('/modules/torqueshed/live-bays') as Promise<any>,
    createLiveBay: (input: Record<string, unknown>): Promise<{ bay: Record<string, any> }> => apiFetch('/modules/torqueshed/live-bays', { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    getLiveBay: (id: string, after = 0): Promise<{ bay: Record<string, any>; messages: Array<Record<string, any>>; cursor: number }> => apiFetch(`/modules/torqueshed/live-bays/${encodeURIComponent(id)}?after=${after}`) as Promise<any>,
    addLiveBayMember: (id: string, input: Record<string, unknown>): Promise<Record<string, any>> => apiFetch(`/modules/torqueshed/live-bays/${encodeURIComponent(id)}/members`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    sendLiveBayMessage: (id: string, input: Record<string, unknown>): Promise<Record<string, any>> => apiFetch(`/modules/torqueshed/live-bays/${encodeURIComponent(id)}/messages`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    closeLiveBay: (id: string): Promise<Record<string, any>> => apiFetch(`/modules/torqueshed/live-bays/${encodeURIComponent(id)}/close`, { method: 'POST', body: JSON.stringify({}) }) as Promise<any>,
    getDiagnosticReport: (id: string): Promise<Record<string, any>> => apiFetch(`/modules/torqueshed/diagnostics/${encodeURIComponent(id)}/report`) as Promise<any>,
    getMarketplaceSeller: (id: string): Promise<Record<string, any>> => apiFetch(`/modules/torqueshed/marketplace/sellers/${encodeURIComponent(id)}`) as Promise<any>,
    searchProduct: (query: string): Promise<{ query: string; results: Array<Record<string, any>> }> => apiFetch(`/modules/torqueshed/search?q=${encodeURIComponent(query)}`) as Promise<any>,
    listActivity: (): Promise<{ events: Array<Record<string, any>>; nextCursor: string | null }> => apiFetch('/modules/torqueshed/activity') as Promise<any>,
    listNotifications: (): Promise<{ notifications: Array<Record<string, any>> }> => apiFetch('/modules/torqueshed/notifications') as Promise<any>,
    getSettings: (): Promise<{ settings: Record<string, any> }> => apiFetch('/modules/torqueshed/settings') as Promise<any>,
    saveSettings: (input: Record<string, unknown>): Promise<{ settings: Record<string, any> }> => apiFetch('/modules/torqueshed/settings', { method: 'PUT', body: JSON.stringify(input) }) as Promise<any>,
    requestExport: (format: 'json' | 'csv', idempotencyKey: string): Promise<Record<string, any>> => apiFetch('/modules/torqueshed/exports', { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify({ format }) }) as Promise<any>,
    listExports: (): Promise<{ exports: Array<Record<string, any>> }> => apiFetch('/modules/torqueshed/exports') as Promise<any>,
    createShareLink: (input: Record<string, unknown>): Promise<{ shareLink: Record<string, any> }> => apiFetch('/modules/torqueshed/share-links', { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    revokeShareLink: (id: string): Promise<Record<string, any>> => apiFetch(`/modules/torqueshed/share-links/${encodeURIComponent(id)}`, { method: 'DELETE' }) as Promise<any>,
    getTorqueAssistStatus: (): Promise<TorqueAssistStatus> =>
      apiFetch('/modules/torqueshed/torque-assist/status') as Promise<TorqueAssistStatus>,
    getTorqueAssistContext: (diagnosticSessionId: string): Promise<Record<string, any>> =>
      apiFetch(
        `/modules/torqueshed/diagnostics/${encodeURIComponent(diagnosticSessionId)}/torque-assist/context`,
      ) as Promise<any>,
    getTorqueAssistHistory: (
      diagnosticSessionId: string,
    ): Promise<{ requests: Array<Record<string, any>> }> =>
      apiFetch(
        `/modules/torqueshed/diagnostics/${encodeURIComponent(diagnosticSessionId)}/torque-assist`,
      ) as Promise<any>,
    getTokenLedger: (): Promise<{
      balance: number;
      ledgerBalance: number;
      reservedUnits: number;
      availableBalance: number;
      entries: Array<Record<string, any>>;
      purchases: Array<Record<string, any>>;
    }> => apiFetch('/modules/torqueshed/token-ledger?limit=25') as Promise<any>,
    purchaseTorqueTokens: (
      input: { diagnosticSessionId: string; packageKey: string },
      idempotencyKey: string,
    ): Promise<{ purchase: Record<string, any>; replayed: boolean }> =>
      apiFetch('/modules/torqueshed/token-purchases/checkout', {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify(input),
      }) as Promise<any>,
    getTorqueTokenPurchaseStatus: (purchaseId: string): Promise<TorqueTokenPurchaseStatus> =>
      apiFetch(`/modules/torqueshed/token-purchases/${encodeURIComponent(purchaseId)}/status`) as Promise<TorqueTokenPurchaseStatus>,
    runTorqueAssist: (
      input: {
        diagnosticSessionId: string;
        followUpAnswers?: Array<{ question: string; answer: string }>;
      },
      idempotencyKey: string,
    ): Promise<TorqueAssistResponse> =>
      apiFetch('/modules/torqueshed/torque-assist', {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify(input),
      }) as Promise<TorqueAssistResponse>,
    authorizeNative: (input: Record<string, unknown>): Promise<{ redirectUri: string; expiresAt: string }> =>
      apiFetch('/modules/torqueshed/native/authorize', {
        method: 'POST',
        body: JSON.stringify(input),
      }) as Promise<any>,
  },
  pulsedesk: {
    listConnectors: () => apiFetch('/modules/pulsedesk/connectors') as Promise<any>,
    createConnector: (input: unknown) => apiFetch('/modules/pulsedesk/connectors', { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    startConnectorOauth: (id: string) => apiFetch(`/modules/pulsedesk/connectors/${encodeURIComponent(id)}/oauth/start`, { method: 'POST', body: JSON.stringify({}) }) as Promise<any>,
    completeConnectorOauth: (id: string, input: unknown) => apiFetch(`/modules/pulsedesk/connectors/${encodeURIComponent(id)}/oauth/callback`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    pollConnector: (id: string) => apiFetch(`/modules/pulsedesk/connectors/${encodeURIComponent(id)}/poll`, { method: 'POST', body: JSON.stringify({}) }) as Promise<any>,
    testIngestConnector: (id: string, input: unknown) => apiFetch(`/modules/pulsedesk/connectors/${encodeURIComponent(id)}/test-ingest`, { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    revokeConnector: (id: string) => apiFetch(`/modules/pulsedesk/connectors/${encodeURIComponent(id)}`, { method: 'DELETE' }) as Promise<any>,
    createPublicIntakePolicy: (input: unknown) => apiFetch('/modules/pulsedesk/public-intake-policies', { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    getServiceDeskDashboard: (): Promise<PulseDeskServiceDashboard> =>
      apiFetch('/modules/pulsedesk/dashboard') as Promise<PulseDeskServiceDashboard>,
    pendingCallIntakes:(tenant:string,after?:string):Promise<{tenantId:string;entries:Array<{id:string;humanId:string;priority:string;createdAt:string;version:number}>;nextCursor:string|null}>=>apiFetch('/modules/pulsedesk/call-intakes/pending'+(after?'?after='+encodeURIComponent(after):''),{headers:{'X-Tenant-Id':tenant}}) as Promise<{tenantId:string;entries:Array<{id:string;humanId:string;priority:string;createdAt:string;version:number}>;nextCursor:string|null}>,
    listServiceTickets: (query = ''): Promise<{ tickets: PulseDeskServiceTicket[]; pagination: { limit: number; offset: number; total: number } }> =>
      apiFetch(`/modules/pulsedesk/tickets${query ? `?${query}` : ''}`) as Promise<any>,
    getServiceTicket: (id: string): Promise<PulseDeskServiceTicketDetail> =>
      apiFetch(`/modules/pulsedesk/tickets/${encodeURIComponent(id)}`) as Promise<PulseDeskServiceTicketDetail>,
    createServiceTicket: (input: Record<string, unknown>): Promise<PulseDeskServiceTicket> =>
      apiFetch('/modules/pulsedesk/tickets', { method: 'POST', body: JSON.stringify(input) }) as Promise<PulseDeskServiceTicket>,
    updateServiceTicket: (id: string, input: Record<string, unknown>): Promise<PulseDeskServiceTicket> =>
      apiFetch(`/modules/pulsedesk/tickets/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }) as Promise<PulseDeskServiceTicket>,
    addTicketReply: (id: string, body: string, idempotencyKey: string): Promise<unknown> =>
      apiFetch(`/modules/pulsedesk/tickets/${encodeURIComponent(id)}/replies`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify({ body, phiAcknowledged: true }) }),
    addTicketInternalNote: (id: string, body: string, idempotencyKey: string): Promise<unknown> =>
      apiFetch(`/modules/pulsedesk/tickets/${encodeURIComponent(id)}/internal-notes`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify({ body, phiAcknowledged: true }) }),
    addTicketTime: (id: string, input: { minutes: number; workType: string; description?: string }, idempotencyKey: string): Promise<unknown> =>
      apiFetch(`/modules/pulsedesk/tickets/${encodeURIComponent(id)}/time-entries`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify({ ...input, phiAcknowledged: true }) }),
    assignServiceTicket: (id: string, input: Record<string, unknown>): Promise<unknown> =>
      apiFetch(`/modules/pulsedesk/tickets/${encodeURIComponent(id)}/assignments`, { method: 'POST', body: JSON.stringify(input) }),
    transitionServiceTicket: (id: string, action: string, expectedVersion: number): Promise<PulseDeskServiceTicket> =>
      apiFetch(`/modules/pulsedesk/tickets/${encodeURIComponent(id)}/actions/${encodeURIComponent(action)}`, { method: 'POST', body: JSON.stringify({ expectedVersion }) }) as Promise<PulseDeskServiceTicket>,
    evaluateServiceTicketSla: (id: string): Promise<unknown> =>
      apiFetch(`/modules/pulsedesk/tickets/${encodeURIComponent(id)}/sla/evaluate`, { method: 'POST', body: JSON.stringify({}) }),
    addVendorEngagement: (id: string, input: Record<string, unknown>): Promise<unknown> =>
      apiFetch(`/modules/pulsedesk/tickets/${encodeURIComponent(id)}/vendor-engagements`, { method: 'POST', body: JSON.stringify(input) }),
    uploadTicketAttachment: (id: string, input: { originalName: string; declaredMimeType?: string; contentBase64: string; visibility: 'requester' | 'internal' }): Promise<unknown> =>
      apiFetch(`/modules/pulsedesk/tickets/${encodeURIComponent(id)}/attachments`, { method: 'POST', body: JSON.stringify({ ...input, phiAcknowledged: true }) }),
    listTicketAttachments: (id: string, visibility: 'requester' | 'internal'): Promise<Array<Record<string, unknown>>> =>
      apiFetch(`/modules/pulsedesk/tickets/${encodeURIComponent(id)}/attachments?visibility=${visibility}`) as Promise<any>,
    bulkServiceTickets: (input: Record<string, unknown>): Promise<unknown> =>
      apiFetch('/modules/pulsedesk/tickets/bulk', { method: 'POST', body: JSON.stringify(input) }),
    getServiceConfiguration: (): Promise<PulseDeskServiceConfiguration> =>
      apiFetch('/modules/pulsedesk/configuration') as Promise<PulseDeskServiceConfiguration>,
    createServiceQueue: (input: { name: string; description?: string }): Promise<unknown> =>
      apiFetch('/modules/pulsedesk/queues', { method: 'POST', body: JSON.stringify(input) }),
    createSlaPolicy: (input: Record<string, unknown>): Promise<unknown> =>
      apiFetch('/modules/pulsedesk/sla-policies', { method: 'POST', body: JSON.stringify(input) }),
    listServiceAssets: (): Promise<{ assets: Array<Record<string, any>> }> =>
      apiFetch('/modules/pulsedesk/assets?limit=100') as Promise<any>,
    listServiceClients: (type?: DirectoryOrganization['type']): Promise<{ organizations: DirectoryOrganization[]; pagination: DirectoryPagination }> =>
      apiFetch(`/modules/pulsedesk/clients?limit=100${type ? `&type=${encodeURIComponent(type)}` : ''}`) as Promise<any>,
    listServiceFacilities: (): Promise<{ sites: DirectorySite[]; pagination: DirectoryPagination }> =>
      apiFetch('/modules/pulsedesk/facilities?limit=100') as Promise<any>,
    listServiceContacts: (): Promise<{ contacts: DirectoryContact[]; pagination: DirectoryPagination }> =>
      apiFetch('/modules/pulsedesk/contacts?limit=100') as Promise<any>,
    createServiceAsset: (input: Record<string, unknown>): Promise<unknown> =>
      apiFetch('/modules/pulsedesk/assets', { method: 'POST', body: JSON.stringify({ ...input, phiAcknowledged: true }) }),
    listSupplyRequests: (): Promise<{ supplyRequests: Array<Record<string, any>> }> =>
      apiFetch('/modules/pulsedesk/supply-requests') as Promise<any>,
    createSupplyRequest: (input: Record<string, unknown>): Promise<unknown> =>
      apiFetch('/modules/pulsedesk/supply-requests', { method: 'POST', body: JSON.stringify({ ...input, phiAcknowledged: true }) }),
    listFacilityRequests: (): Promise<{ facilityRequests: Array<Record<string, any>> }> =>
      apiFetch('/modules/pulsedesk/facility-requests') as Promise<any>,
    createFacilityRequest: (input: Record<string, unknown>): Promise<unknown> =>
      apiFetch('/modules/pulsedesk/facility-requests', { method: 'POST', body: JSON.stringify({ ...input, phiAcknowledged: true }) }),
    listKnowledge: (): Promise<{ articles: Array<Record<string, any>> }> =>
      apiFetch('/modules/pulsedesk/knowledge') as Promise<any>,
    createKnowledge: (input: Record<string, unknown>): Promise<unknown> =>
      apiFetch('/modules/pulsedesk/knowledge', { method: 'POST', body: JSON.stringify({ ...input, phiAcknowledged: true }) }),
    listSavedViews: (): Promise<{ savedViews: Array<Record<string, any>> }> =>
      apiFetch('/modules/pulsedesk/saved-views') as Promise<any>,
    createSavedView: (input: Record<string, unknown>): Promise<unknown> =>
      apiFetch('/modules/pulsedesk/saved-views', { method: 'POST', body: JSON.stringify(input) }),
    getNotificationPreferences: (): Promise<Record<string, any>> =>
      apiFetch('/modules/pulsedesk/notification-preferences') as Promise<any>,
    saveNotificationPreferences: (input: Record<string, unknown>): Promise<Record<string, any>> =>
      apiFetch('/modules/pulsedesk/notification-preferences', { method: 'PUT', body: JSON.stringify(input) }) as Promise<any>,
    listDepartments: (includeInactive = true): Promise<PulseDeskDepartmentsResponse> => {
      const query = includeInactive ? '?includeInactive=true' : '';
      return apiFetch(`/modules/pulsedesk/departments${query}`) as Promise<PulseDeskDepartmentsResponse>;
    },
    createDepartment: (name: string): Promise<PulseDeskDepartment> =>
      apiFetch('/modules/pulsedesk/departments', {
        method: 'POST',
        body: JSON.stringify({ name }),
      }) as Promise<PulseDeskDepartment>,
    updateDepartment: (
      id: string,
      input: { expectedVersion: number; name?: string; active?: boolean; description?: string | null; directoryOrganizationId?: string | null; directorySiteId?: string | null },
    ): Promise<PulseDeskDepartment> =>
      apiFetch(`/modules/pulsedesk/departments/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }) as Promise<PulseDeskDepartment>,
    listAssignees: (): Promise<PulseDeskAssigneesResponse> =>
      apiFetch('/modules/pulsedesk/assignees') as Promise<PulseDeskAssigneesResponse>,
    listRequests: (filters?: PulseDeskRequestFilters): Promise<PulseDeskRequestsResponse> => {
      const query = new URLSearchParams();
      if (filters?.status) query.set('status', filters.status);
      if (filters?.priority) query.set('priority', filters.priority);
      if (filters?.category) query.set('category', filters.category);
      if (filters?.departmentId) query.set('departmentId', filters.departmentId);
      if (filters?.assignedToUserId) query.set('assignedToUserId', filters.assignedToUserId);
      if (filters?.isPatientImpacting !== undefined) {
        query.set('isPatientImpacting', String(filters.isPatientImpacting));
      }
      if (filters?.search) query.set('search', filters.search);
      if (filters?.limit) query.set('limit', String(filters.limit));
      const suffix = query.size > 0 ? `?${query.toString()}` : '';
      return apiFetch(`/modules/pulsedesk/requests${suffix}`) as Promise<PulseDeskRequestsResponse>;
    },
    createRequest: (input: PulseDeskRequestCreateInput): Promise<PulseDeskRequest> =>
      apiFetch('/modules/pulsedesk/requests', {
        method: 'POST',
        body: JSON.stringify(input),
      }) as Promise<PulseDeskRequest>,
    getRequest: (id: string): Promise<PulseDeskRequestDetailResponse> =>
      apiFetch(`/modules/pulsedesk/requests/${encodeURIComponent(id)}`) as Promise<PulseDeskRequestDetailResponse>,
    updateRequest: (id: string, input: PulseDeskRequestUpdateInput): Promise<PulseDeskRequest> =>
      apiFetch(`/modules/pulsedesk/requests/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }) as Promise<PulseDeskRequest>,
    transitionRequest: (
      id: string,
      input: {
        expectedVersion: number;
        toStatus: PulseDeskRequestStatus;
        reasonCode?: PulseDeskEscalationReasonCode;
      },
    ): Promise<PulseDeskRequest> =>
      apiFetch(`/modules/pulsedesk/requests/${encodeURIComponent(id)}/transitions`, {
        method: 'POST',
        body: JSON.stringify(input),
      }) as Promise<PulseDeskRequest>,
  },
  techdeck: {
    dispatchAssignees:(tenant:string,after?:string):Promise<{tenantId:string;assignees:{id:string;name:string}[];nextCursor:string|null}>=>apiFetch('/modules/techdeck/dispatch/assignees'+(after?'?after='+encodeURIComponent(after):''),{headers:{'X-Tenant-Id':tenant}}) as Promise<{tenantId:string;assignees:{id:string;name:string}[];nextCursor:string|null}>,
    ticketRunbooks:(tenant:string,ticket:string,after?:string):Promise<TechDeckTicketRunbookPage>=>apiFetch('/modules/techdeck/tickets/'+encodeURIComponent(ticket)+'/runbook-references'+(after?'?after='+encodeURIComponent(after):''),{headers:{'X-Tenant-Id':tenant}}) as Promise<TechDeckTicketRunbookPage>,
    resolveTicketWithRunbook:(tenant:string,ticket:string,command:string,input:TechDeckRunbookResolutionInput):Promise<TechDeckRunbookResolutionReceipt>=>apiFetch('/modules/techdeck/tickets/'+encodeURIComponent(ticket)+'/runbook-resolution/'+encodeURIComponent(command),{method:'PUT',headers:{'X-Tenant-Id':tenant},body:JSON.stringify(input)}) as Promise<TechDeckRunbookResolutionReceipt>,
    attachTicketRunbook:(tenant:string,ticket:string,command:string,input:TechDeckTicketRunbookInput):Promise<TechDeckTicketRunbookReceipt>=>apiFetch('/modules/techdeck/tickets/'+encodeURIComponent(ticket)+'/runbook-references/'+encodeURIComponent(command),{method:'PUT',headers:{'X-Tenant-Id':tenant},body:JSON.stringify(input)}) as Promise<TechDeckTicketRunbookReceipt>,
    followups:(tenant:string):Promise<{tenantId:string;actorId:string;entries:Array<TechDeckFollowupReceipt&{number:number;title:string;needsReview:boolean}>;more:boolean}>=>apiFetch('/modules/techdeck/followups',{headers:{'X-Tenant-Id':tenant}}) as Promise<{tenantId:string;actorId:string;entries:Array<TechDeckFollowupReceipt&{number:number;title:string;needsReview:boolean}>;more:boolean}>,
    recordFollowup:(tenant:string,ticket:string,command:string,input:TechDeckFollowupInput):Promise<TechDeckFollowupReceipt>=>apiFetch('/modules/techdeck/tickets/'+encodeURIComponent(ticket)+'/followup/'+encodeURIComponent(command),{method:'PUT',headers:{'X-Tenant-Id':tenant},body:JSON.stringify(input)}) as Promise<TechDeckFollowupReceipt>,
    recordRecurrence:(tenant:string,ticket:string,command:string,input:TechDeckRecurrenceInput):Promise<TechDeckRecurrenceReceipt>=>apiFetch('/modules/techdeck/tickets/'+encodeURIComponent(ticket)+'/recurrence/'+encodeURIComponent(command),{method:'PUT',headers:{'X-Tenant-Id':tenant},body:JSON.stringify(input)}) as Promise<TechDeckRecurrenceReceipt>,
    recordWorkLog:(tenant:string,ticket:string,command:string,input:TechDeckWorkLogInput):Promise<TechDeckWorkLogReceipt>=>apiFetch('/modules/techdeck/tickets/'+encodeURIComponent(ticket)+'/work-log/'+encodeURIComponent(command),{method:'PUT',headers:{'X-Tenant-Id':tenant},body:JSON.stringify(input)}) as Promise<TechDeckWorkLogReceipt>,
    dispatchTicket:(tenant:string,ticket:string,command:string,input:TechDeckDispatchInput):Promise<TechDeckDispatchReceipt>=>apiFetch('/modules/techdeck/tickets/'+encodeURIComponent(ticket)+'/dispatch/'+encodeURIComponent(command),{method:'PUT',headers:{'X-Tenant-Id':tenant},body:JSON.stringify(input)}) as Promise<TechDeckDispatchReceipt>,
    getWorkspace: (): Promise<TechDeckWorkspaceResponse> =>
      apiFetch('/modules/techdeck/workspace') as Promise<TechDeckWorkspaceResponse>,
    getConfigurationItem: (id: string): Promise<TechDeckAsset> =>
      apiFetch(`/modules/techdeck/configuration-items/${encodeURIComponent(id)}`) as Promise<TechDeckAsset>,
    getDocument: (id: string): Promise<TechDeckDocument> =>
      apiFetch(`/modules/techdeck/documents/${encodeURIComponent(id)}`) as Promise<TechDeckDocument>,
    getEvidence: (id: string): Promise<TechDeckEvidence> =>
      apiFetch(`/modules/techdeck/evidence/${encodeURIComponent(id)}`) as Promise<TechDeckEvidence>,
    getReport: (id: string): Promise<TechDeckReport> =>
      apiFetch(`/modules/techdeck/reports/${encodeURIComponent(id)}`) as Promise<TechDeckReport>,
    getLiteralWorkspace: (): Promise<TechDeckLiteralWorkspaceResponse> =>
      apiFetch('/modules/techdeck/literal-workspace') as Promise<TechDeckLiteralWorkspaceResponse>,
    literalAction: (
      path: string,
      input: Record<string, unknown>,
      options?: { method?: 'POST' | 'PUT' | 'PATCH'; idempotencyKey?: string },
    ): Promise<Record<string, any>> => apiFetch(`/modules/techdeck/${path.replace(/^\/+/, '')}`, {
      method: options?.method ?? 'POST',
      headers: options?.idempotencyKey ? { 'Idempotency-Key': options.idempotencyKey } : undefined,
      body: JSON.stringify(input),
    }) as Promise<Record<string, any>>,
    createConfigurationItem: (input: Partial<TechDeckAsset> & { name: string; type: TechDeckAssetType }): Promise<TechDeckAsset> =>
      apiFetch('/modules/techdeck/configuration-items', { method: 'POST', body: JSON.stringify(input) }) as Promise<TechDeckAsset>,
    updateConfigurationItem: (id: string, input: Record<string, unknown> & { expectedVersion: number }): Promise<TechDeckAsset> =>
      apiFetch(`/modules/techdeck/configuration-items/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }) as Promise<TechDeckAsset>,
    createRelationship: (input: { sourceAssetId: string; targetAssetId: string; relationshipType: string; notes?: string }): Promise<TechDeckConfigurationRelationship> =>
      apiFetch('/modules/techdeck/relationships', { method: 'POST', body: JSON.stringify(input) }) as Promise<TechDeckConfigurationRelationship>,
    createDocument: (input: { title: string; pageType: string; content: string; summary?: string; directoryOrganizationId?: string }): Promise<TechDeckDocument> =>
      apiFetch('/modules/techdeck/documents', { method: 'POST', body: JSON.stringify(input) }) as Promise<TechDeckDocument>,
    updateDocument: (id: string, input: { expectedVersion: number; title: string; content: string; changeNote: string }): Promise<TechDeckDocument> =>
      apiFetch(`/modules/techdeck/documents/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }) as Promise<TechDeckDocument>,
    transitionDocument: (id: string, expectedVersion: number, transition: 'review' | 'approve' | 'publish'): Promise<TechDeckDocument> =>
      apiFetch(`/modules/techdeck/documents/${encodeURIComponent(id)}/${transition}`, { method: 'POST', body: JSON.stringify({ expectedVersion }) }) as Promise<TechDeckDocument>,
    createEvidence: (input: { title: string; evidenceType: string; summary?: string; configurationItemId?: string }): Promise<TechDeckEvidence> =>
      apiFetch('/modules/techdeck/evidence', { method: 'POST', body: JSON.stringify(input) }) as Promise<TechDeckEvidence>,
    generateReport: (name: string, reportType: string): Promise<TechDeckReport> =>
      apiFetch('/modules/techdeck/reports', { method: 'POST', body: JSON.stringify({ name, reportType }) }) as Promise<TechDeckReport>,
    downloadReport: (id: string, format: 'json' | 'csv'): Promise<Blob> =>
      apiDownload(`/modules/techdeck/reports/${encodeURIComponent(id)}/download?format=${format}`),
    downloadCompliancePacket: (id: string): Promise<Blob> =>
      apiDownload(`/modules/techdeck/compliance-packets/${encodeURIComponent(id)}/download`),
    addTime: (input: { workedAt: string; minutes: number; billable?: boolean; ticketId?: string; configurationItemId?: string; notes?: string }): Promise<TechDeckTimeEntry> =>
      apiFetch('/modules/techdeck/time', { method: 'POST', body: JSON.stringify(input) }) as Promise<TechDeckTimeEntry>,
    getOps: (): Promise<TechDeckOpsResponse> =>
      apiFetch('/modules/techdeck/ops') as Promise<TechDeckOpsResponse>,
    createAsset: (input: {
      name: string;
      type?: TechDeckAssetType;
      hostname?: string;
      ipAddress?: string;
      operatingSystem?: string;
      health?: TechDeckAssetHealth;
      notes?: string;
    }): Promise<TechDeckAsset> => apiFetch('/modules/techdeck/assets', {
      method: 'POST', body: JSON.stringify(input),
    }) as Promise<TechDeckAsset>,
    updateAsset: (
      id: string,
      input: { expectedVersion: number; health?: TechDeckAssetHealth; lastSeenAt?: string | null; notes?: string | null },
    ): Promise<TechDeckAsset> => apiFetch(`/modules/techdeck/assets/${encodeURIComponent(id)}`, {
      method: 'PATCH', body: JSON.stringify(input),
    }) as Promise<TechDeckAsset>,
    createRunbook: (input: {
      name: string;
      platform: TechDeckRunbookPlatform;
      purpose: string;
      scriptText: string;
      riskLevel?: TechDeckRunbookRisk;
    }): Promise<TechDeckRunbook> => apiFetch('/modules/techdeck/runbooks', {
      method: 'POST', body: JSON.stringify(input),
    }) as Promise<TechDeckRunbook>,
    approveRunbook: (id: string, expectedVersion: number): Promise<TechDeckRunbook> =>
      apiFetch(`/modules/techdeck/runbooks/${encodeURIComponent(id)}/approve`, {
        method: 'POST', body: JSON.stringify({ expectedVersion }),
      }) as Promise<TechDeckRunbook>,
    retireRunbook: (id: string, expectedVersion: number): Promise<TechDeckRunbook> =>
      apiFetch(`/modules/techdeck/runbooks/${encodeURIComponent(id)}/retire`, {
        method: 'POST', body: JSON.stringify({ expectedVersion }),
      }) as Promise<TechDeckRunbook>,
    list: (filters?: {
      status?: TechDeckTicketStatus;
      priority?: TechDeckTicketPriority;
      assignment?: 'mine' | 'unassigned';
      search?: string;
    }): Promise<TechDeckTicketListResponse> => {
      const query = new URLSearchParams();
      if (filters?.status) query.set('status', filters.status);
      if (filters?.priority) query.set('priority', filters.priority);
      if (filters?.assignment) query.set('assignment', filters.assignment);
      if (filters?.search) query.set('search', filters.search);
      const suffix = query.size > 0 ? `?${query.toString()}` : '';
      return apiFetch(`/modules/techdeck/tickets${suffix}`) as Promise<TechDeckTicketListResponse>;
    },
    get: (id: string): Promise<TechDeckTicket> =>
      apiFetch(`/modules/techdeck/tickets/${encodeURIComponent(id)}`) as Promise<TechDeckTicket>,
    create: (input: TechDeckTicketCreateInput): Promise<TechDeckTicket> =>
      apiFetch('/modules/techdeck/tickets', {
        method: 'POST',
        body: JSON.stringify(input),
      }) as Promise<TechDeckTicket>,
    update: (id: string, input: TechDeckTicketUpdateInput): Promise<TechDeckTicket> =>
      apiFetch(`/modules/techdeck/tickets/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }) as Promise<TechDeckTicket>,
    updateStatus: (id: string, status: TechDeckTicketStatus): Promise<TechDeckTicket> =>
      apiFetch(`/modules/techdeck/tickets/${encodeURIComponent(id)}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      }) as Promise<TechDeckTicket>,
    delete: (id: string): Promise<{ ok: true }> =>
      apiFetch(`/modules/techdeck/tickets/${encodeURIComponent(id)}`, { method: 'DELETE' }) as Promise<{ ok: true }>,
  },
  tradeflowkit: {
    revenue: (): Promise<TradeFlowKitRevenueResponse> =>
      apiFetch('/modules/tradeflowkit/revenue') as Promise<TradeFlowKitRevenueResponse>,
    revenuePage: <K extends TradeFlowKitRevenueKind>(kind: K, input: { q?: string; cursor?: string; customerId?: string; limit?: number } = {}, signal?: AbortSignal, tenantId?: string): Promise<TradeFlowKitRevenuePage<K>> => {
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries(input)) if (value !== undefined && value !== '') query.set(key, String(value));
      return apiFetch(`/modules/tradeflowkit/revenue/${kind}?${query}`, { signal, headers: tenantId ? { 'X-Tenant-Id': tenantId } : undefined }) as Promise<TradeFlowKitRevenuePage<K>>;
    },
    revenueRecord: <K extends TradeFlowKitRevenueKind>(kind: K, id: string, signal?: AbortSignal, tenantId?: string): Promise<{ item: TradeFlowKitRevenueRecord<K>; related: TradeFlowKitRevenueRelated }> =>
      apiFetch(`/modules/tradeflowkit/revenue/${kind}/${encodeURIComponent(id)}`, { signal, headers: tenantId ? { 'X-Tenant-Id': tenantId } : undefined }) as Promise<{ item: TradeFlowKitRevenueRecord<K>; related: TradeFlowKitRevenueRelated }>,
    publicLink: (documentType: 'quotes' | 'invoices' | 'customers', id: string): Promise<{ token: string; path: string }> =>
      apiFetch(`/modules/tradeflowkit/${documentType}/${encodeURIComponent(id)}/public-link`, { method: 'POST' }) as Promise<{ token: string; path: string }>,
    search: (query: string): Promise<TradeFlowKitSearchResponse> =>
      apiFetch(`/modules/tradeflowkit/search?q=${encodeURIComponent(query)}`) as Promise<TradeFlowKitSearchResponse>,
    trash: (): Promise<TradeFlowKitTrashResponse> =>
      apiFetch('/modules/tradeflowkit/trash') as Promise<TradeFlowKitTrashResponse>,
    restoreCustomer: (id: string, expectedVersion: number): Promise<{ ok: true; customer: { id: string; version: number } }> =>
      apiFetch(`/modules/tradeflowkit/trash/customers/${encodeURIComponent(id)}/restore`, { method: 'POST', body: JSON.stringify({ expectedVersion }) }) as Promise<{ ok: true; customer: { id: string; version: number } }>,
    restoreJob: (id: string, expectedVersion: number): Promise<{ ok: true; job: { id: string; version: number } }> =>
      apiFetch(`/modules/tradeflowkit/trash/jobs/${encodeURIComponent(id)}/restore`, { method: 'POST', body: JSON.stringify({ expectedVersion }) }) as Promise<{ ok: true; job: { id: string; version: number } }>,
    restoreInvoice: (id: string, expectedVersion: number): Promise<{ ok: true; invoice: { id: string; version: number } }> =>
      apiFetch(`/modules/tradeflowkit/trash/invoices/${encodeURIComponent(id)}/restore`, { method: 'POST', body: JSON.stringify({ expectedVersion }) }) as Promise<{ ok: true; invoice: { id: string; version: number } }>,
    bulkJobStatus: (records: TradeFlowKitBulkRecord[], status: string, key: string): Promise<TradeFlowKitBulkResult> =>
      apiFetch('/modules/tradeflowkit/jobs/bulk-status', {
        method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify({ records, status }),
      }) as Promise<TradeFlowKitBulkResult>,
    bulkRestoreJobs: (records: TradeFlowKitBulkRecord[], key: string): Promise<TradeFlowKitBulkResult> =>
      apiFetch('/modules/tradeflowkit/trash/jobs/bulk-restore', {
        method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify({ records }),
      }) as Promise<TradeFlowKitBulkResult>,
    bulkRestoreInvoices: (records: TradeFlowKitBulkRecord[], key: string): Promise<TradeFlowKitBulkResult> =>
      apiFetch('/modules/tradeflowkit/trash/invoices/bulk-restore', {
        method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify({ records }),
      }) as Promise<TradeFlowKitBulkResult>,
    bulkMarkInvoicesPaid: (
      records: TradeFlowKitBulkRecord[],
      input: { method: string; reference?: string; notes?: string },
      key: string,
    ): Promise<TradeFlowKitBulkResult> => apiFetch('/modules/tradeflowkit/invoices/bulk-mark-paid', {
      method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify({ records, ...input }),
    }) as Promise<TradeFlowKitBulkResult>,
    messageLead: (
      id: string,
      channel: 'email' | 'sms',
      idempotencyKey: string,
      input: { template?: string; subject?: string } = {},
    ): Promise<{ status: 'queued'; duplicate: boolean }> =>
      apiFetch(`/modules/tradeflowkit/leads/${encodeURIComponent(id)}/send-${channel}`, {
        method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(input),
      }) as Promise<{ status: 'queued'; duplicate: boolean }>,
    leadOperationsSettings: (): Promise<any> =>
      apiFetch('/modules/tradeflowkit/leads/settings') as Promise<any>,
    updateLeadOperationsSettings: (input: Record<string, unknown>): Promise<any> =>
      apiFetch('/modules/tradeflowkit/leads/settings', { method: 'PATCH', body: JSON.stringify(input) }) as Promise<any>,
    updateLeadCaptureForm: (id: string, input: Record<string, unknown>): Promise<any> =>
      apiFetch(`/modules/tradeflowkit/leads/capture-form/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }) as Promise<any>,
    applyLeadOperationsTemplate: (input: { templateKey: string; expectedVersion: number; expectedCaptureFormVersion: number }): Promise<any> =>
      apiFetch('/modules/tradeflowkit/leads/settings/apply-template', { method: 'POST', body: JSON.stringify(input) }) as Promise<any>,
    leadSourceAdapters: (): Promise<any> =>
      apiFetch('/modules/tradeflowkit/leads/source-adapters') as Promise<any>,
    validateLeadSourceAdapter: (adapterKey: string, sample: Record<string, unknown>, key: string): Promise<any> =>
      apiFetch(`/modules/tradeflowkit/leads/source-adapters/${encodeURIComponent(adapterKey)}/validate`, {
        method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify({ sample }),
      }) as Promise<any>,
    leadSourceEvents: (): Promise<any> =>
      apiFetch('/modules/tradeflowkit/leads/source-events?limit=20') as Promise<any>,
    leadFollowups: (leadId: string): Promise<any> =>
      apiFetch(`/modules/tradeflowkit/leads/${encodeURIComponent(leadId)}/followups`) as Promise<any>,
    queueLeadFollowup: (leadId: string, followupId: string, expectedVersion: number, key: string): Promise<any> =>
      apiFetch(`/modules/tradeflowkit/leads/${encodeURIComponent(leadId)}/followups/${encodeURIComponent(followupId)}/queue`, {
        method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify({ expectedVersion }),
      }) as Promise<any>,
    completeLeadFollowup: (leadId: string, followupId: string, expectedVersion: number): Promise<any> =>
      apiFetch(`/modules/tradeflowkit/leads/${encodeURIComponent(leadId)}/followups/${encodeURIComponent(followupId)}/complete`, {
        method: 'POST', body: JSON.stringify({ expectedVersion }),
      }) as Promise<any>,
    testLeadOperationsEmail: (expectedVersion: number, key: string): Promise<any> =>
      apiFetch('/modules/tradeflowkit/leads/test-message', {
        method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify({ channel: 'email', confirmDelivery: true, expectedVersion }),
      }) as Promise<any>,
    paymentProvider: (): Promise<any> =>
      apiFetch('/modules/tradeflowkit/payments/provider') as Promise<any>,
    authorizePaymentProvider: (): Promise<{ authorizeUrl: string; expiresInSeconds: number }> =>
      apiFetch('/modules/tradeflowkit/payments/connect/authorize') as Promise<{ authorizeUrl: string; expiresInSeconds: number }>,
    disconnectPaymentProvider: (): Promise<void> =>
      apiFetch('/modules/tradeflowkit/payments/connect', { method: 'DELETE' }) as Promise<void>,
    createPaymentLink: (id: string, expectedVersion: number, key: string): Promise<{ checkoutUrl: string | null; replay: boolean }> =>
      apiFetch(`/modules/tradeflowkit/invoices/${encodeURIComponent(id)}/payment-link`, {
        method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify({ expectedVersion }),
      }) as Promise<{ checkoutUrl: string | null; replay: boolean }>,
    createCustomer: (input: TradeFlowKitCustomerImportRow & { directoryOrganizationId?: string }): Promise<TradeFlowKitCustomer> =>
      apiFetch('/modules/tradeflowkit/customers', { method: 'POST', body: JSON.stringify(input) }) as Promise<TradeFlowKitCustomer>,
    updateCustomer: (id: string, input: TradeFlowKitCustomerImportRow & { expectedVersion: number }): Promise<TradeFlowKitCustomer> =>
      apiFetch(`/modules/tradeflowkit/customers/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }) as Promise<TradeFlowKitCustomer>,
    archiveCustomer: (id: string, expectedVersion: number): Promise<{ ok: true; customer: TradeFlowKitCustomer }> =>
      apiFetch(`/modules/tradeflowkit/customers/${encodeURIComponent(id)}`, { method: 'DELETE', body: JSON.stringify({ expectedVersion }) }) as Promise<{ ok: true; customer: TradeFlowKitCustomer }>,
    importCustomers: (customers: TradeFlowKitCustomerImportRow[], idempotencyKey: string): Promise<TradeFlowKitCustomerImportResult> =>
      apiFetch('/modules/tradeflowkit/customers/import', {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({ customers }),
      }) as Promise<TradeFlowKitCustomerImportResult>,
    importJobs: (jobs: TradeFlowKitJobImportRow[], idempotencyKey: string): Promise<TradeFlowKitRecordImportResult> =>
      apiFetch('/modules/tradeflowkit/jobs/import', {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({ jobs }),
      }) as Promise<TradeFlowKitRecordImportResult>,
    importInvoices: (invoices: TradeFlowKitInvoiceImportRow[], idempotencyKey: string): Promise<TradeFlowKitRecordImportResult> =>
      apiFetch('/modules/tradeflowkit/invoices/import', {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({ invoices }),
      }) as Promise<TradeFlowKitRecordImportResult>,
    createJob: (input: { customerId: string; title: string; priority?: string }, key?: string, tenantId?: string): Promise<TradeFlowKitJob> =>
      apiFetch('/modules/tradeflowkit/jobs', { method: 'POST', headers: { ...(key ? { 'Idempotency-Key': key } : {}), ...(tenantId ? { 'X-Tenant-Id': tenantId } : {}) }, body: JSON.stringify(input) }) as Promise<TradeFlowKitJob>,
    createQuote: (input: {
      customerId: string; jobId?: string; lineItems: TradeFlowKitLineItem[]; taxRateBps?: number;
      discountCents?: number; notes?: string; expiresAt?: string;
    }): Promise<TradeFlowKitQuote> =>
      apiFetch('/modules/tradeflowkit/quotes', { method: 'POST', body: JSON.stringify(input) }) as Promise<TradeFlowKitQuote>,
    updateQuote: (id: string, input: {
      expectedVersion: number; customerId: string; jobId?: string; lineItems: TradeFlowKitLineItem[];
      taxRateBps?: number; discountCents?: number; notes?: string; expiresAt?: string;
    }): Promise<TradeFlowKitQuote> =>
      apiFetch(`/modules/tradeflowkit/quotes/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }) as Promise<TradeFlowKitQuote>,
    archiveQuote: (id: string, expectedVersion: number): Promise<{ ok: true; quote: TradeFlowKitQuote }> =>
      apiFetch(`/modules/tradeflowkit/quotes/${encodeURIComponent(id)}`, { method: 'DELETE', body: JSON.stringify({ expectedVersion }) }) as Promise<{ ok: true; quote: TradeFlowKitQuote }>,
    quoteToJob: (id: string, expectedVersion: number, title?: string): Promise<TradeFlowKitJob> =>
      apiFetch(`/modules/tradeflowkit/quotes/${encodeURIComponent(id)}/job`, { method: 'POST', body: JSON.stringify({ expectedVersion, title }) }) as Promise<TradeFlowKitJob>,
    transitionQuote: (id: string, expectedVersion: number, status: string): Promise<TradeFlowKitQuote> =>
      apiFetch(`/modules/tradeflowkit/quotes/${encodeURIComponent(id)}/transition`, { method: 'POST', body: JSON.stringify({ expectedVersion, status }) }) as Promise<TradeFlowKitQuote>,
    invoiceQuote: (id: string, expectedVersion: number): Promise<TradeFlowKitInvoice> =>
      apiFetch(`/modules/tradeflowkit/quotes/${encodeURIComponent(id)}/invoice`, { method: 'POST', body: JSON.stringify({ expectedVersion }) }) as Promise<TradeFlowKitInvoice>,
    createInvoice: (input: {
      customerId: string; jobId?: string; lineItems: TradeFlowKitLineItem[]; taxRateBps?: number;
      discountCents?: number; notes?: string; dueDate?: string;
    }): Promise<TradeFlowKitInvoice> =>
      apiFetch('/modules/tradeflowkit/invoices', { method: 'POST', body: JSON.stringify(input) }) as Promise<TradeFlowKitInvoice>,
    updateInvoice: (id: string, input: {
      expectedVersion: number; customerId: string; jobId?: string; lineItems: TradeFlowKitLineItem[];
      taxRateBps?: number; discountCents?: number; notes?: string; dueDate?: string;
    }): Promise<TradeFlowKitInvoice> =>
      apiFetch(`/modules/tradeflowkit/invoices/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }) as Promise<TradeFlowKitInvoice>,
    archiveInvoice: (id: string, expectedVersion: number): Promise<{ ok: true; invoice: TradeFlowKitInvoice }> =>
      apiFetch(`/modules/tradeflowkit/invoices/${encodeURIComponent(id)}`, { method: 'DELETE', body: JSON.stringify({ expectedVersion }) }) as Promise<{ ok: true; invoice: TradeFlowKitInvoice }>,
    transitionInvoice: (id: string, expectedVersion: number, status: string): Promise<TradeFlowKitInvoice> =>
      apiFetch(`/modules/tradeflowkit/invoices/${encodeURIComponent(id)}/transition`, { method: 'POST', body: JSON.stringify({ expectedVersion, status }) }) as Promise<TradeFlowKitInvoice>,
    payInvoice: (id: string, expectedVersion: number, paymentMethod: string, paymentReference?: string): Promise<TradeFlowKitInvoice> =>
      apiFetch(`/modules/tradeflowkit/invoices/${encodeURIComponent(id)}/pay`, { method: 'POST', body: JSON.stringify({ expectedVersion, paymentMethod, paymentReference }) }) as Promise<TradeFlowKitInvoice>,
    operations: (filters?: { status?: string; search?: string; limit?: number; offset?: number }): Promise<TradeFlowKitOperationsResponse> => {
      const query = new URLSearchParams();
      if (filters?.status) query.set('status', filters.status);
      if (filters?.search) query.set('search', filters.search);
      if (filters?.limit) query.set('limit', String(filters.limit));
      if (filters?.offset) query.set('offset', String(filters.offset));
      const suffix = query.size ? `?${query.toString()}` : '';
      return apiFetch(`/modules/tradeflowkit/operations${suffix}`) as Promise<TradeFlowKitOperationsResponse>;
    },
    recurringJobs: (): Promise<{ schedules: TradeFlowKitRecurringSchedule[] }> =>
      apiFetch('/modules/tradeflowkit/recurring-jobs') as Promise<{ schedules: TradeFlowKitRecurringSchedule[] }>,
    createRecurringJob: (input: {
      name: string;
      customerId: string;
      siteId?: string;
      assignedToUserId?: string;
      title: string;
      description?: string;
      priority: 'low' | 'normal' | 'high' | 'urgent';
      intervalDays: number;
      durationMinutes: number;
      nextRunAt: string;
    }): Promise<{ schedule: TradeFlowKitRecurringSchedule }> =>
      apiFetch('/modules/tradeflowkit/recurring-jobs', { method: 'POST', body: JSON.stringify(input) }) as Promise<{ schedule: TradeFlowKitRecurringSchedule }>,
    updateRecurringJob: (
      id: string,
      expectedVersion: number,
      enabled: boolean,
      nextRunAt?: string,
    ): Promise<{ schedule: TradeFlowKitRecurringSchedule }> =>
      apiFetch(`/modules/tradeflowkit/recurring-jobs/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ expectedVersion, enabled, ...(nextRunAt ? { nextRunAt } : {}) }),
      }) as Promise<{ schedule: TradeFlowKitRecurringSchedule }>,
    savedViews: (resource?: TradeFlowKitSavedView['resource']): Promise<{ savedViews: TradeFlowKitSavedView[] }> =>
      apiFetch(`/modules/tradeflowkit/saved-views${resource ? `?resource=${encodeURIComponent(resource)}` : ''}`) as Promise<{ savedViews: TradeFlowKitSavedView[] }>,
    createSavedView: (input: {
      resource: TradeFlowKitSavedView['resource']; name: string; filters: Record<string, string>;
      sort: TradeFlowKitSavedView['sort']; isShared?: boolean;
    }): Promise<TradeFlowKitSavedView> =>
      apiFetch('/modules/tradeflowkit/saved-views', { method: 'POST', body: JSON.stringify(input) }) as Promise<TradeFlowKitSavedView>,
    deleteSavedView: (id: string): Promise<{ ok: true; savedView: TradeFlowKitSavedView }> =>
      apiFetch(`/modules/tradeflowkit/saved-views/${encodeURIComponent(id)}`, { method: 'DELETE' }) as Promise<{ ok: true; savedView: TradeFlowKitSavedView }>,
    job: (id: string, tenantId?: string) => apiFetch(`/modules/tradeflowkit/jobs/${encodeURIComponent(id)}`, { cache: 'no-store', headers: tenantId ? { 'X-Tenant-Id': tenantId } : undefined }),
    updateJob: (id: string, input: Record<string, unknown>): Promise<TradeFlowKitJob> =>
      apiFetch(`/modules/tradeflowkit/jobs/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }) as Promise<TradeFlowKitJob>,
    archiveJob: (id: string, expectedVersion: number): Promise<{ ok: true; job: TradeFlowKitJob }> =>
      apiFetch(`/modules/tradeflowkit/jobs/${encodeURIComponent(id)}`, { method: 'DELETE', body: JSON.stringify({ expectedVersion }) }) as Promise<{ ok: true; job: TradeFlowKitJob }>,
    createTask: (jobId: string, input: { title: string; description?: string; priority?: string; dueAt?: string; sortOrder?: number; workflowStageId?: string }): Promise<TradeFlowKitTask> =>
      apiFetch(`/modules/tradeflowkit/jobs/${encodeURIComponent(jobId)}/tasks`, { method: 'POST', body: JSON.stringify(input) }) as Promise<TradeFlowKitTask>,
    updateTask: (id: string, input: Record<string, unknown>): Promise<TradeFlowKitTask> =>
      apiFetch(`/modules/tradeflowkit/tasks/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }) as Promise<TradeFlowKitTask>,
    addTaskDependency: (id: string, dependsOnTaskId: string) =>
      apiFetch(`/modules/tradeflowkit/tasks/${encodeURIComponent(id)}/dependencies`, { method: 'POST', body: JSON.stringify({ dependsOnTaskId }) }),
    workflows: (entityType?: 'job' | 'task'): Promise<TradeFlowKitWorkflow[]> =>
      apiFetch(`/modules/tradeflowkit/workflows${entityType ? `?entityType=${entityType}` : ''}`) as Promise<TradeFlowKitWorkflow[]>,
    createWorkflow: (input: {
      name: string; description?: string; entityType: 'job' | 'task'; isDefault?: boolean;
      stages: Array<{ name: string; color?: string; position?: number; mappedStatus?: string | null }>;
    }): Promise<TradeFlowKitWorkflow> =>
      apiFetch('/modules/tradeflowkit/workflows', { method: 'POST', body: JSON.stringify(input) }) as Promise<TradeFlowKitWorkflow>,
    updateWorkflow: (id: string, input: { expectedVersion: number; name?: string; description?: string; isDefault?: boolean }): Promise<TradeFlowKitWorkflow> =>
      apiFetch(`/modules/tradeflowkit/workflows/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }) as Promise<TradeFlowKitWorkflow>,
    addWorkflowStage: (workflowId: string, input: {
      expectedWorkflowVersion: number; name: string; color?: string; position?: number; mappedStatus?: string | null;
    }): Promise<TradeFlowKitWorkflowStage & { workflowVersion: number }> =>
      apiFetch(`/modules/tradeflowkit/workflows/${encodeURIComponent(workflowId)}/stages`, { method: 'POST', body: JSON.stringify(input) }) as Promise<TradeFlowKitWorkflowStage & { workflowVersion: number }>,
    updateWorkflowStage: (id: string, input: {
      expectedVersion: number; name?: string; color?: string; position?: number; mappedStatus?: string | null;
    }): Promise<TradeFlowKitWorkflowStage> =>
      apiFetch(`/modules/tradeflowkit/workflow-stages/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }) as Promise<TradeFlowKitWorkflowStage>,
    archiveWorkflow: (id: string, expectedVersion: number): Promise<{ ok: true }> =>
      apiFetch(`/modules/tradeflowkit/workflows/${encodeURIComponent(id)}`, { method: 'DELETE', body: JSON.stringify({ expectedVersion }) }) as Promise<{ ok: true }>,
    tasks: (filters?: { scope?: 'mine' | 'team'; status?: string; search?: string; jobId?: string; limit?: number; offset?: number }): Promise<TradeFlowKitTaskList> => {
      const query = new URLSearchParams();
      if (filters?.scope) query.set('scope', filters.scope);
      if (filters?.status) query.set('status', filters.status);
      if (filters?.search) query.set('search', filters.search);
      if (filters?.jobId) query.set('jobId', filters.jobId);
      if (filters?.limit) query.set('limit', String(filters.limit));
      if (filters?.offset) query.set('offset', String(filters.offset));
      const suffix = query.size ? `?${query.toString()}` : '';
      return apiFetch(`/modules/tradeflowkit/tasks${suffix}`) as Promise<TradeFlowKitTaskList>;
    },
    task: (id: string) => apiFetch(`/modules/tradeflowkit/tasks/${encodeURIComponent(id)}`),
    archiveTask: (id: string, expectedVersion: number): Promise<{ ok: true }> =>
      apiFetch(`/modules/tradeflowkit/tasks/${encodeURIComponent(id)}`, { method: 'DELETE', body: JSON.stringify({ expectedVersion }) }) as Promise<{ ok: true }>,
    activity: (filters?: { entityType?: string; entityId?: string; limit?: number; offset?: number }): Promise<{ items: TradeFlowKitActivity[] }> => {
      const query = new URLSearchParams();
      if (filters?.entityType) query.set('entityType', filters.entityType);
      if (filters?.entityId) query.set('entityId', filters.entityId);
      if (filters?.limit) query.set('limit', String(filters.limit));
      if (filters?.offset) query.set('offset', String(filters.offset));
      const suffix = query.size ? `?${query.toString()}` : '';
      return apiFetch(`/modules/tradeflowkit/activity${suffix}`) as Promise<{ items: TradeFlowKitActivity[] }>;
    },
    transitionJobWorkflow: (id: string, workflowStageId: string, expectedVersion: number): Promise<TradeFlowKitJob> =>
      apiFetch(`/modules/tradeflowkit/jobs/${encodeURIComponent(id)}/workflow-transition`, {
        method: 'POST', body: JSON.stringify({ workflowStageId, expectedVersion }),
      }) as Promise<TradeFlowKitJob>,
    convertLead: (id: string) => apiFetch(`/modules/tradeflowkit/leads/${encodeURIComponent(id)}/convert`, {
      method: 'POST', headers: { 'Idempotency-Key': `lead-convert:${id}` }, body: '{}',
    }),
    recordPayment: (id: string, input: { expectedVersion: number; amountCents: number; method: string; reference?: string }, key: string) =>
      apiFetch(`/modules/tradeflowkit/invoices/${encodeURIComponent(id)}/payments`, { method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify(input) }),
    settings: (): Promise<TradeFlowKitSettings> => apiFetch('/modules/tradeflowkit/settings') as Promise<TradeFlowKitSettings>,
    updateSettings: (input: Partial<TradeFlowKitSettings> & { expectedVersion: number }): Promise<TradeFlowKitSettings> =>
      apiFetch('/modules/tradeflowkit/settings', { method: 'PATCH', body: JSON.stringify(input) }) as Promise<TradeFlowKitSettings>,
    list: (filters?: { status?: string; search?: string }) => {
      const query = new URLSearchParams();
      if (filters?.status) query.set('status', filters.status);
      if (filters?.search) query.set('search', filters.search);
      const suffix = query.size > 0 ? `?${query.toString()}` : '';
      return apiFetch(`/modules/tradeflowkit/leads${suffix}`);
    },
    get: (id: string) => apiFetch(`/modules/tradeflowkit/leads/${encodeURIComponent(id)}`),
    create: (input: {
      name: string;
      phone?: string;
      email?: string;
      serviceType?: string;
      description?: string;
      urgency?: 'normal' | 'urgent' | 'emergency';
      estimatedValueCents?: number | null;
      nextFollowUpAt?: string | null;
      consentToSms?: boolean;
    }) => apiFetch('/modules/tradeflowkit/leads', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
    update: (id: string, input: Record<string, unknown>) =>
      apiFetch(`/modules/tradeflowkit/leads/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    delete: (id: string) =>
      apiFetch(`/modules/tradeflowkit/leads/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  },
  callcommand: {
    workspace: () => apiFetch('/modules/callcommand-ai/workspace'),
    productWorkspace: () => apiFetch('/modules/callcommand-ai/product/workspace?history=live'),
    commercialWorkspace: () => apiFetch('/modules/callcommand-ai/product/commercial/workspace'),
    setupStatus: (tenantId?: string) => apiFetch('/modules/callcommand-ai/product/commercial/setup', {cache:'no-store', ...(tenantId ? { headers: { 'X-Tenant-Id': tenantId } } : {}) }),
    setupLookup: (key: string, tenantId: string) => apiFetch(`/modules/callcommand-ai/product/commercial/setup/orders/by-key?key=${encodeURIComponent(key)}`, {cache:'no-store', headers: { 'X-Tenant-Id': tenantId }}),
    setupReceptionist: (input: Record<string, unknown>, tenantId?: string) => apiFetch('/modules/callcommand-ai/product/commercial/setup/receptionist', { method: 'POST', body: JSON.stringify(input), ...(tenantId ? { headers: { 'X-Tenant-Id': tenantId } } : {}) }),
    setupSelectNumber: (input: Record<string, unknown>, tenantId?: string) => apiFetch('/modules/callcommand-ai/product/commercial/setup/orders', { method: 'POST', body: JSON.stringify(input), ...(tenantId ? { headers: { 'X-Tenant-Id': tenantId } } : {}) }),
    setupContinue: (id: string, tenantId?: string) => apiFetch(`/modules/callcommand-ai/product/commercial/setup/orders/${encodeURIComponent(id)}/continue`, { method: 'POST', body: '{}', ...(tenantId ? { headers: { 'X-Tenant-Id': tenantId } } : {}) }),
    setupPreflight: (id: string, tenantId: string) => apiFetch(`/modules/callcommand-ai/product/commercial/setup/orders/${encodeURIComponent(id)}/preflight`, {cache:'no-store', headers:{'X-Tenant-Id':tenantId}}),
    setupProviderReview: (id: string, tenantId?: string) => apiFetch(`/modules/callcommand-ai/product/commercial/setup/orders/${encodeURIComponent(id)}/provider-review`, {cache:'no-store', ...(tenantId ? { headers: { 'X-Tenant-Id': tenantId } } : {}) }),
    setupRecoverExisting: (id: string, payload: {numberOrderId:string;phone:string;confirmExistingOwnership:true},tenantId?: string) => apiFetch(`/modules/callcommand-ai/product/commercial/setup/orders/${encodeURIComponent(id)}/recover-existing`, {method:'POST',body:JSON.stringify(payload), ...(tenantId ? { headers: { 'X-Tenant-Id': tenantId } } : {}) }),
    setupCancel: (id: string, tenantId?: string) => apiFetch(`/modules/callcommand-ai/product/commercial/setup/orders/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: '{}', ...(tenantId ? { headers: { 'X-Tenant-Id': tenantId } } : {}) }),
    commercialSearchNumbers: (input: Record<string, unknown>, tenantId?: string) =>
      apiFetch('/modules/callcommand-ai/product/commercial/numbers/search', { method: 'POST', body: JSON.stringify(input), ...(tenantId ? { headers: { 'X-Tenant-Id': tenantId } } : {}) }),
    commercialProvisionNumber: (input: Record<string, unknown>, tenantId?: string) =>
      apiFetch('/modules/callcommand-ai/product/commercial/numbers/provision', { method: 'POST', body: JSON.stringify(input), ...(tenantId ? { headers: { 'X-Tenant-Id': tenantId } } : {}) }),
    commercialConnectNumber: (input: Record<string, unknown>) =>
      apiFetch('/modules/callcommand-ai/product/commercial/numbers/connect', { method: 'POST', body: JSON.stringify(input) }),
    commercialNumberHealth: (id: string) =>
      apiFetch(`/modules/callcommand-ai/product/commercial/numbers/${encodeURIComponent(id)}/health`, { method: 'POST', body: JSON.stringify({}) }),
    commercialRepairNumber: (id: string, tenantId?: string) =>
      apiFetch(`/modules/callcommand-ai/product/commercial/numbers/${encodeURIComponent(id)}/repair`, { method: 'POST', body: JSON.stringify({}), ...(tenantId ? { headers: { 'X-Tenant-Id': tenantId } } : {}) }),
    commercialReconcileNumbers: (input: Record<string, unknown> = {}) =>
      apiFetch('/modules/callcommand-ai/product/commercial/numbers/reconcile', { method: 'POST', body: JSON.stringify(input) }),
    commercialNumberBilling: (input: Record<string, unknown>, tenantId?: string) =>
      apiFetch('/modules/callcommand-ai/product/commercial/numbers/billing', { method: 'POST', body: JSON.stringify(input), ...(tenantId ? { headers: { 'X-Tenant-Id': tenantId } } : {}) }),
    commercialReleaseNumber: (id: string, input: Record<string, unknown>) =>
      apiFetch(`/modules/callcommand-ai/product/commercial/numbers/${encodeURIComponent(id)}/release`, { method: 'POST', body: JSON.stringify(input) }),
    commercialCancelNumberRelease: (id: string) =>
      apiFetch(`/modules/callcommand-ai/product/commercial/numbers/${encodeURIComponent(id)}/release/cancel`, { method: 'POST', body: JSON.stringify({ confirmCancel: true }) }),
    commercialExecuteNumberRelease: (id: string) =>
      apiFetch(`/modules/callcommand-ai/product/commercial/numbers/${encodeURIComponent(id)}/release/execute`, { method: 'POST', body: JSON.stringify({ confirmExecute: true }) }),
    commercialUpdateRuntime: (input: Record<string, unknown>, tenantId?: string) =>
      apiFetch('/modules/callcommand-ai/product/commercial/runtime-settings', { method: 'PATCH', body: JSON.stringify(input), ...(tenantId ? { headers: { 'X-Tenant-Id': tenantId } } : {}) }),
    commercialUpsertAlertRule: (channelId: string, input: Record<string, unknown>) =>
      apiFetch(`/modules/callcommand-ai/product/commercial/channels/${encodeURIComponent(channelId)}/alert-rule`, { method: 'PUT', body: JSON.stringify(input) }),
    commercialLaneCheckout: (input: Record<string, unknown>) =>
      apiFetch('/modules/callcommand-ai/product/commercial/lane-checkout', { method: 'POST', body: JSON.stringify(input) }),
    mspWorkspace: () => apiFetch('/modules/callcommand-ai/product/msp/workspace?history=live'),
    mspUpdateSettings: (input: Record<string, unknown>) =>
      apiFetch('/modules/callcommand-ai/product/msp/settings', { method: 'PATCH', body: JSON.stringify(input) }),
    mspConfigureOrganization: (input: Record<string, unknown>) =>
      apiFetch('/modules/callcommand-ai/product/msp/organizations', { method: 'POST', body: JSON.stringify(input) }),
    mspConfigureTrustedLine: (input: Record<string, unknown>) =>
      apiFetch('/modules/callcommand-ai/product/msp/trusted-lines', { method: 'POST', body: JSON.stringify(input) }),
    mspVerifyTrustedLine: (id: string, input: Record<string, unknown>) =>
      apiFetch(`/modules/callcommand-ai/product/msp/trusted-lines/${encodeURIComponent(id)}/verify`, { method: 'POST', body: JSON.stringify(input) }),
    mspSetTrustedLineStatus: (id: string, input: Record<string, unknown>) =>
      apiFetch(`/modules/callcommand-ai/product/msp/trusted-lines/${encodeURIComponent(id)}/status`, { method: 'POST', body: JSON.stringify(input) }),
    mspConfigureContact: (input: Record<string, unknown>) =>
      apiFetch('/modules/callcommand-ai/product/msp/contacts', { method: 'POST', body: JSON.stringify(input) }),
    mspIssueSupportLink: (input: Record<string, unknown>) =>
      apiFetch('/modules/callcommand-ai/product/msp/support-links', { method: 'POST', body: JSON.stringify(input) }),
    mspIssueIntakeSupportLink: (input: Record<string, unknown>) =>
      apiFetch('/modules/callcommand-ai/product/msp/support-links/intake', { method: 'POST', body: JSON.stringify(input) }),
    mspSetSupportLinkStatus: (id: string, input: Record<string, unknown>) =>
      apiFetch(`/modules/callcommand-ai/product/msp/support-links/${encodeURIComponent(id)}/status`, { method: 'POST', body: JSON.stringify(input) }),
    mspConfigureIntegration: (input: Record<string, unknown>) =>
      apiFetch('/modules/callcommand-ai/product/msp/integrations', { method: 'POST', body: JSON.stringify(input) }),
    mspIntegrationKillSwitch: (id: string, active: boolean) =>
      apiFetch(`/modules/callcommand-ai/product/msp/integrations/${encodeURIComponent(id)}/kill-switch`, { method: 'POST', body: JSON.stringify({ active }) }),
    mspCreateActionDraft: (input: Record<string, unknown>) =>
      apiFetch('/modules/callcommand-ai/product/msp/action-catalog', { method: 'POST', body: JSON.stringify(input) }),
    mspEvaluatePolicy: (input: Record<string, unknown>) =>
      apiFetch('/modules/callcommand-ai/product/msp/policy/evaluate', { method: 'POST', body: JSON.stringify(input) }),
    mspSimulateIntake: (input: Record<string, unknown>) =>
      apiFetch('/modules/callcommand-ai/product/msp/simulate/intake', { method: 'POST', body: JSON.stringify(input) }),
    productCall: (id: string) => apiFetch(`/modules/callcommand-ai/product/calls/${encodeURIComponent(id)}?history=live`),
    productCreateChannel: (input: Record<string, unknown>) =>
      apiFetch('/modules/callcommand-ai/product/channels', { method: 'POST', body: JSON.stringify(input) }),
    productUpdateChannel: (id: string, input: Record<string, unknown>) =>
      apiFetch(`/modules/callcommand-ai/product/channels/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }),
    productCreateProfile: (input: Record<string, unknown>) =>
      apiFetch('/modules/callcommand-ai/product/profiles', { method: 'POST', body: JSON.stringify(input) }),
    productUpdateProfile: (id: string, input: Record<string, unknown>) =>
      apiFetch(`/modules/callcommand-ai/product/profiles/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }),
    productArchiveProfile: (id: string) =>
      apiFetch(`/modules/callcommand-ai/product/profiles/${encodeURIComponent(id)}/archive`, { method: 'POST', body: JSON.stringify({}) }),
    productArchiveFlow: (id: string) =>
      apiFetch(`/modules/callcommand-ai/product/flows/${encodeURIComponent(id)}/archive`, { method: 'POST', body: JSON.stringify({}) }),
    productCreateTarget: (input: Record<string, unknown>) =>
      apiFetch('/modules/callcommand-ai/product/transfer-targets', { method: 'POST', body: JSON.stringify(input) }),
    productStartTargetVerification: (id: string, input: Record<string, unknown> = {}) =>
      apiFetch(`/modules/callcommand-ai/product/transfer-targets/${encodeURIComponent(id)}/verification/start`, { method: 'POST', body: JSON.stringify(input) }),
    productCheckTargetVerification: (id: string, input: Record<string, unknown>) =>
      apiFetch(`/modules/callcommand-ai/product/transfer-targets/${encodeURIComponent(id)}/verification/check`, { method: 'POST', body: JSON.stringify(input) }),
    productCreateFlow: (input: Record<string, unknown>) =>
      apiFetch('/modules/callcommand-ai/product/flows', { method: 'POST', body: JSON.stringify(input) }),
    productUpdateFlow: (id: string, input: Record<string, unknown>) =>
      apiFetch(`/modules/callcommand-ai/product/flows/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(input) }),
    productPublishFlow: (id: string) =>
      apiFetch(`/modules/callcommand-ai/product/flows/${encodeURIComponent(id)}/publish`, { method: 'POST', body: JSON.stringify({}) }),
    productCreateRule: (input: Record<string, unknown>) =>
      apiFetch('/modules/callcommand-ai/product/automation-rules', { method: 'POST', body: JSON.stringify(input) }),
    productUpdateRule: (id: string, input: Record<string, unknown>) =>
      apiFetch(`/modules/callcommand-ai/product/automation-rules/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }),
    productProcessCall: (id: string, input: Record<string, unknown>) =>
      apiFetch(`/modules/callcommand-ai/product/calls/${encodeURIComponent(id)}/process`, { method: 'POST', body: JSON.stringify(input) }),
    productReport: (id: string) =>
      apiDownload(`/modules/callcommand-ai/product/calls/${encodeURIComponent(id)}/report`, { method: 'POST' }),
    productSimulate: (input: Record<string, unknown>) =>
      apiFetch('/modules/callcommand-ai/product/simulate', { method: 'POST', body: JSON.stringify(input) }),
    productUpdateSession: (id: string, input: Record<string, unknown>) =>
      apiFetch(`/modules/callcommand-ai/product/switchboard/sessions/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }),
    productEndSession: (id: string) =>
      apiFetch(`/modules/callcommand-ai/product/switchboard/sessions/${encodeURIComponent(id)}/end`, { method: 'POST', body: JSON.stringify({}) }),
    productTransfer: (id: string, targetId: string) =>
      apiFetch(`/modules/callcommand-ai/product/switchboard/sessions/${encodeURIComponent(id)}/transfer`, { method: 'POST', body: JSON.stringify({ targetId }) }),
    productUpdateObject: (type: 'tickets' | 'leads' | 'tasks', id: string, input: Record<string, unknown>) =>
      apiFetch(`/modules/callcommand-ai/product/${type}/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }),
    get: (id: string) => apiFetch(`/modules/callcommand-ai/calls/${id}`),
    createChannel: (input: Record<string, unknown>) =>
      apiFetch('/modules/callcommand-ai/channels', { method: 'POST', body: JSON.stringify(input) }),
    createProfile: (input: Record<string, unknown>) =>
      apiFetch('/modules/callcommand-ai/profiles', { method: 'POST', body: JSON.stringify(input) }),
    createTransferTarget: (input: Record<string, unknown>) =>
      apiFetch('/modules/callcommand-ai/transfer-targets', { method: 'POST', body: JSON.stringify(input) }),
    grantConsent: (input: Record<string, unknown>) =>
      apiFetch('/modules/callcommand-ai/consents', { method: 'POST', body: JSON.stringify(input) }),
    suppress: (input: Record<string, unknown>) =>
      apiFetch('/modules/callcommand-ai/suppressions', { method: 'POST', body: JSON.stringify(input) }),
    place: (input: Record<string, unknown>) =>
      apiFetch('/modules/callcommand-ai/calls', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    draftFollowup: (id: string, input: Record<string, unknown>) =>
      apiFetch(`/modules/callcommand-ai/calls/${encodeURIComponent(id)}/followups`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    setDisposition: (id: string, input: Record<string, unknown>) =>
      apiFetch(`/modules/callcommand-ai/calls/${encodeURIComponent(id)}/disposition`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    telephonyStatus: () => apiFetch('/modules/callcommand-ai/telephony/status'),
  },
  studyforge: {
    completeWorkspace: () => apiFetch('/modules/studyforge-ai/complete-workspace'),
    completeSet: (id: string) => apiFetch(`/modules/studyforge-ai/study-sets/${encodeURIComponent(id)}`),
    savePreferences: (input: Record<string, unknown>) =>
      apiFetch('/modules/studyforge-ai/preferences', { method: 'PUT', body: JSON.stringify(input) }),
    createFolder: (input: { name: string; color?: string }) =>
      apiFetch('/modules/studyforge-ai/folders', { method: 'POST', body: JSON.stringify(input) }),
    createCompleteSet: (input: Record<string, unknown>) =>
      apiFetch('/modules/studyforge-ai/study-sets', { method: 'POST', body: JSON.stringify(input) }),
    updateCompleteSet: (id: string, input: Record<string, unknown>) =>
      apiFetch(`/modules/studyforge-ai/study-sets/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }),
    deleteCompleteSet: (id: string) =>
      apiFetch(`/modules/studyforge-ai/study-sets/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    copyCompleteSet: (id: string, action: 'duplicate' | 'regenerate', input: Record<string, unknown>) =>
      apiFetch(`/modules/studyforge-ai/study-sets/${encodeURIComponent(id)}/${action}`, { method: 'POST', body: JSON.stringify(input) }),
    submitCompleteQuiz: (id: string, input: Record<string, unknown>) =>
      apiFetch(`/modules/studyforge-ai/study-sets/${encodeURIComponent(id)}/quiz-attempts`, { method: 'POST', body: JSON.stringify(input) }),
    startFlashcardSession: (id: string, idempotencyKey: string) =>
      apiFetch(`/modules/studyforge-ai/study-sets/${encodeURIComponent(id)}/flashcard-sessions`, { method: 'POST', body: JSON.stringify({ idempotencyKey }) }),
    reviewSessionCard: (sessionId: string, cardId: string, input: Record<string, unknown>) =>
      apiFetch(`/modules/studyforge-ai/flashcard-sessions/${encodeURIComponent(sessionId)}/cards/${encodeURIComponent(cardId)}`, { method: 'POST', body: JSON.stringify(input) }),
    completeFlashcardSession: (sessionId: string, durationSeconds: number) =>
      apiFetch(`/modules/studyforge-ai/flashcard-sessions/${encodeURIComponent(sessionId)}/complete`, { method: 'PATCH', body: JSON.stringify({ durationSeconds }) }),
    completePlanItem: (setId: string, sessionId: string, completed: boolean) =>
      apiFetch(`/modules/studyforge-ai/study-sets/${encodeURIComponent(setId)}/plan-sessions/${encodeURIComponent(sessionId)}/complete`, { method: 'PATCH', body: JSON.stringify({ completed }) }),
    createCountdown: (input: Record<string, unknown>) =>
      apiFetch('/modules/studyforge-ai/exam-countdowns', { method: 'POST', body: JSON.stringify(input) }),
    deleteCountdown: (id: string) =>
      apiFetch(`/modules/studyforge-ai/exam-countdowns/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    account: () => apiFetch('/modules/studyforge-ai/account'),
    list: () => apiFetch('/modules/studyforge-ai/sessions'),
    create: (source: string) =>
      apiFetch('/modules/studyforge-ai/sessions', {
        method: 'POST',
        body: JSON.stringify({ source }),
      }),
    delete: (id: string) =>
      apiFetch(`/modules/studyforge-ai/sessions/${id}`, { method: 'DELETE' }),
    workspace: () => apiFetch('/modules/studyforge-ai/workspace'),
    createSubject: (input: { name: string; courseCode?: string | null; description?: string | null }) =>
      apiFetch('/modules/studyforge-ai/subjects', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    createSource: (input: { subjectId?: string | null; title: string; sourceType: 'note'; body: string }) =>
      apiFetch('/modules/studyforge-ai/sources', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    uploadSource: (input: {
      subjectId?: string | null;
      title: string;
      originalName: string;
      mimeType: string;
      contentBase64: string;
      idempotencyKey: string;
    }) => {
      const { idempotencyKey, ...body } = input;
      return apiFetch('/modules/studyforge-ai/sources/document', {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify(body),
      });
    },
    generate: (input: {
      sourceId: string;
      subjectId?: string | null;
      type: 'deck' | 'quiz' | 'study_plan';
      title: string;
      targetDate?: string | null;
      idempotencyKey: string;
    }) => apiFetch('/modules/studyforge-ai/generations', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
    setStatus: (entity: 'decks' | 'quizzes' | 'plans', id: string, status: string, expectedVersion: number) =>
      apiFetch(`/modules/studyforge-ai/${entity}/${encodeURIComponent(id)}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status, expectedVersion }),
      }),
    updateCard: (id: string, input: { question?: string; answer?: string; sourceExcerpt?: string | null; expectedVersion: number }) =>
      apiFetch(`/modules/studyforge-ai/cards/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    updateQuestion: (id: string, input: {
      question?: string;
      choices?: string[];
      correctIndex?: number;
      explanation?: string;
      sourceExcerpt?: string | null;
      expectedVersion: number;
    }) => apiFetch(`/modules/studyforge-ai/questions/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),
    submitAttempt: (quizId: string, answers: Array<{ questionId: string; selectedIndex: number }>) =>
      apiFetch(`/modules/studyforge-ai/quizzes/${encodeURIComponent(quizId)}/attempts`, {
        method: 'POST',
        body: JSON.stringify({ answers }),
      }),
    reviewCard: (cardId: string, rating: 'again' | 'hard' | 'good' | 'easy', expectedVersion?: number) =>
      apiFetch(`/modules/studyforge-ai/cards/${encodeURIComponent(cardId)}/reviews`, {
        method: 'POST',
        body: JSON.stringify({ rating, ...(expectedVersion ? { expectedVersion } : {}) }),
      }),
    completeSession: (id: string, completed: boolean, expectedVersion: number) =>
      apiFetch(`/modules/studyforge-ai/plan-sessions/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ completed, expectedVersion }),
      }),
    updatePlanSession: (id: string, input: {
      title?: string;
      focus?: string;
      scheduledFor?: string | null;
      estimatedMinutes?: number;
      expectedVersion: number;
    }) => apiFetch(`/modules/studyforge-ai/plan-sessions/${encodeURIComponent(id)}/content`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),
  },
  ninjamation: {
    workspace: () => apiFetch('/modules/ninjamation/workspace'),
    detail: (id: string) =>
      apiFetch(`/modules/ninjamation/scripts/${encodeURIComponent(id)}`),
    create: (input: {
      name: string;
      description?: string;
      language: 'powershell' | 'python' | 'batch' | 'bash';
      category?: string;
      riskTier?: 'low' | 'medium' | 'high';
      content: string;
    }) =>
      apiFetch('/modules/ninjamation/scripts', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    update: (id: string, input: Record<string, unknown>) =>
      apiFetch(`/modules/ninjamation/scripts/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    submitReview: (id: string, expectedVersion: number, note?: string) =>
      apiFetch(`/modules/ninjamation/scripts/${encodeURIComponent(id)}/review`, {
        method: 'POST',
        body: JSON.stringify({ expectedVersion, note }),
      }),
    approve: (id: string, expectedVersion: number, note?: string) =>
      apiFetch(`/modules/ninjamation/scripts/${encodeURIComponent(id)}/approve`, {
        method: 'POST',
        body: JSON.stringify({ expectedVersion, note }),
      }),
    reject: (id: string, expectedVersion: number, note?: string) =>
      apiFetch(`/modules/ninjamation/scripts/${encodeURIComponent(id)}/reject`, {
        method: 'POST',
        body: JSON.stringify({ expectedVersion, note }),
      }),
    retire: (id: string, expectedVersion: number, note?: string) =>
      apiFetch(`/modules/ninjamation/scripts/${encodeURIComponent(id)}/retire`, {
        method: 'POST',
        body: JSON.stringify({ expectedVersion, note }),
      }),
    generate: (input: {
      idempotencyKey: string;
      prompt: string;
      name?: string;
      description?: string;
      language: 'powershell' | 'python' | 'batch' | 'bash';
      category?: string;
      riskTier?: 'low' | 'medium' | 'high';
    }) =>
      apiFetch('/modules/ninjamation/generations', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    download: (id: string) =>
      apiDownload(`/modules/ninjamation/scripts/${encodeURIComponent(id)}/downloads`, {
        method: 'POST',
      }),
    productWorkspace: () => apiFetch('/modules/ninjamation/product/workspace'),
    reviewedCatalog: (tenantId:string) => apiFetch('/modules/ninjamation/product/reviewed-catalog',{cache:'no-store',headers:{'X-Tenant-Id':tenantId}}),
    adoptReviewedCatalog: (tenantId:string,manifestDigest:string) => apiFetch('/modules/ninjamation/product/reviewed-catalog/adopt',{method:'POST',body:JSON.stringify({manifestDigest,confirmed:true}),headers:{'X-Tenant-Id':tenantId}}),
    productScripts: (query: Record<string, string | number | boolean | null | undefined> = {}) => {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
      return apiFetch(`/modules/ninjamation/product/scripts${params.size ? `?${params}` : ''}`);
    },
    productDetail: (id: string) => apiFetch(`/modules/ninjamation/product/scripts/${encodeURIComponent(id)}`),
    favorite: (id: string) => apiFetch(`/modules/ninjamation/product/scripts/${encodeURIComponent(id)}/favorite`, { method: 'POST', body: '{}' }),
    unfavorite: (id: string) => apiFetch(`/modules/ninjamation/product/scripts/${encodeURIComponent(id)}/favorite`, { method: 'DELETE' }),
    productDownload: (id: string, reviewed?: {expectedVersion:number;expectedSha256:string}) => apiDownload(`/modules/ninjamation/product/scripts/${encodeURIComponent(id)}/download`, {
      method:'POST',...(reviewed?{headers:{'Content-Type':'application/json'},body:JSON.stringify(reviewed)}:{})
    }),
    productGenerate: (input: {
      idempotencyKey: string;
      prompt: string;
      name?: string;
      description?: string;
      language: 'powershell' | 'python' | 'batch' | 'bash';
      category?: string;
      riskTier?: 'low' | 'medium' | 'high';
    }) => apiFetch('/modules/ninjamation/product/generations', { method: 'POST', body: JSON.stringify(input) }),
    queueSync: (input: { idempotencyKey: string; commit?: string }) => apiFetch('/modules/ninjamation/product/sync-runs', { method: 'POST', body: JSON.stringify(input) }),
    syncRuns: () => apiFetch('/modules/ninjamation/product/sync-runs'),
    syncDetail: (id: string) => apiFetch(`/modules/ninjamation/product/sync-runs/${encodeURIComponent(id)}`),
    retrySync: (id: string, idempotencyKey: string) => apiFetch(`/modules/ninjamation/product/sync-runs/${encodeURIComponent(id)}/retry`, { method: 'POST', body: JSON.stringify({ idempotencyKey }) }),
    account: () => apiFetch('/modules/ninjamation/product/account'),
    admin: () => apiFetch('/modules/ninjamation/product/admin'),
    adminScript: (id: string, action: 'deprecate' | 'restore') => apiFetch(`/modules/ninjamation/product/admin/scripts/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ action }) }),
    updateSyncSchedule: (input: { intervalSeconds: number; enabled: boolean }) => apiFetch('/modules/ninjamation/product/admin/sync-schedule', { method: 'PUT', body: JSON.stringify(input) }),
  },
  outcall: {
    workspace: () => apiFetch('/modules/outcall/workspace'),
    callsPage: (before: string) => apiFetch(`/modules/outcall/calls?before=${encodeURIComponent(before)}`),
    callRecord: (id: string) => apiFetch(`/modules/outcall/calls/${encodeURIComponent(id)}`),
    workQueue: () => apiFetch('/modules/outcall/calls/work-queue'),
    callOutcome: (id: string) => apiFetch(`/modules/outcall/calls/${encodeURIComponent(id)}/outcome`),
    requestStatus: (key: string) => apiFetch(`/modules/outcall/calls/by-request-key?key=${encodeURIComponent(key)}`),
    acceptSafety: () => apiFetch('/modules/outcall/onboarding/accept-safety', {
      method: 'POST',
      body: JSON.stringify({ accepted: true }),
    }),
    verifyPhone: (phone: string, verificationCode: string) =>
      apiFetch('/modules/outcall/phone-verification', {
        method: 'POST',
        body: JSON.stringify({ phone, verificationCode }),
      }),
    startPhoneVerification: (phone: string) =>
      apiFetch('/modules/outcall/phone-verification/start', {
        method: 'POST',
        body: JSON.stringify({ phone }),
      }),
    confirmPhoneVerification: (phone: string, verificationCode: string) =>
      apiFetch('/modules/outcall/phone-verification/confirm', {
        method: 'POST',
        body: JSON.stringify({ phone, verificationCode }),
      }),
    createProfile: (input: { name: string; message: string }) =>
      apiFetch('/modules/outcall/profiles', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    profileEditReview: (id:string) => apiFetch(`/modules/outcall/profiles/${encodeURIComponent(id)}/edit-review`),
    updateProfile: (id: string, input: { name: string; message: string; expectedVersion?:number;voice?:string;language?:string }) =>
      apiFetch(`/modules/outcall/profiles/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify(input),
      }),
    deleteProfile: (id: string) =>
      apiFetch(`/modules/outcall/profiles/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    createTrigger: (input: { profileId: string; phrase: string; neutralReply: string; delaySeconds: number }) =>
      apiFetch('/modules/outcall/triggers', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    updateTrigger: (id: string, input: { profileId: string; phrase: string; neutralReply: string; delaySeconds: number }) =>
      apiFetch(`/modules/outcall/triggers/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify(input),
      }),
    deleteTrigger: (id: string) =>
      apiFetch(`/modules/outcall/triggers/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    schedule: (input: { profileId: string; runAt?: string; idempotencyKey: string; expectedPhoneMasked?:string;expectedPhoneVerifiedAt?:string }) =>
      apiFetch('/modules/outcall/calls', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    cancellationReview: (id:string) => apiFetch(`/modules/outcall/calls/${encodeURIComponent(id)}/cancel-review`),
    cancelReviewed: (id:string,reviewToken:string) => apiFetch(`/modules/outcall/calls/${encodeURIComponent(id)}/cancel`,{method:'POST',body:JSON.stringify({reviewToken,confirmedCancellation:true})}),
    cancel: (id: string) =>
      apiFetch(`/modules/outcall/calls/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
    exportData: (password: string) =>
      apiFetch('/modules/outcall/data-export', {
        method: 'POST',
        body: JSON.stringify({ password }),
      }),
    deleteData: (password: string, confirmation: string) =>
      apiFetch('/modules/outcall/data-deletion', {
        method: 'POST',
        body: JSON.stringify({ password, confirmation }),
      }),
  },
  launchkit: {
    templates: () => apiFetch('/modules/ninja-launch-kit/templates'),
    workspace: () => apiFetch('/modules/ninja-launch-kit/workspace'),
    detail: (id: string) => apiFetch(`/modules/ninja-launch-kit/launches/${encodeURIComponent(id)}`),
    create: (input: Record<string, unknown>) =>
      apiFetch('/modules/ninja-launch-kit/launches', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    update: (id: string, input: Record<string, unknown>) =>
      apiFetch(`/modules/ninja-launch-kit/launches/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    createTask: (id: string, input: Record<string, unknown>) =>
      apiFetch(`/modules/ninja-launch-kit/launches/${encodeURIComponent(id)}/tasks`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    updatePhase: (id: string, input: Record<string, unknown>) =>
      apiFetch(`/modules/ninja-launch-kit/phases/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    updateMilestone: (id: string, input: Record<string, unknown>) =>
      apiFetch(`/modules/ninja-launch-kit/milestones/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    updateTask: (id: string, input: Record<string, unknown>) =>
      apiFetch(`/modules/ninja-launch-kit/tasks/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    updateArtifact: (id: string, input: Record<string, unknown>) =>
      apiFetch(`/modules/ninja-launch-kit/artifacts/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    generate: (id: string, idempotencyKey: string) =>
      apiFetch(`/modules/ninja-launch-kit/launches/${encodeURIComponent(id)}/generations`, {
        method: 'POST',
        body: JSON.stringify({ idempotencyKey }),
      }),
    export: (id: string, format: 'json' | 'markdown' | 'csv') =>
      apiFetch(`/modules/ninja-launch-kit/launches/${encodeURIComponent(id)}/exports`, {
        method: 'POST',
        body: JSON.stringify({ format }),
      }),
    addAsset: (id: string, input: { originalName: string; mimeType: string; contentBase64: string }) =>
      apiFetch(`/modules/ninja-launch-kit/launches/${encodeURIComponent(id)}/assets`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    productOverview: () => apiFetch('/modules/ninja-launch-kit/product/overview'),
    productTemplates: () => apiFetch('/modules/ninja-launch-kit/product/catalog/templates'),
    productTemplate: (slug: string) => apiFetch(`/modules/ninja-launch-kit/product/catalog/templates/${encodeURIComponent(slug)}`),
    previewProductKit: (input: Record<string, unknown>) =>
      apiFetch('/modules/ninja-launch-kit/product/kits/preview', { method: 'POST', body: JSON.stringify(input) }),
    productKit: (id: string) => apiFetch(`/modules/ninja-launch-kit/product/kits/${encodeURIComponent(id)}`),
    productKits: (query = '') => apiFetch(`/modules/ninja-launch-kit/product/kits${query}`),
    createProductKit: (input: Record<string, unknown>) =>
      apiFetch('/modules/ninja-launch-kit/product/kits', { method: 'POST', body: JSON.stringify(input) }),
    updateProductKit: (id: string, input: Record<string, unknown>) =>
      apiFetch(`/modules/ninja-launch-kit/product/kits/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }),
    duplicateProductKit: (id: string, input: Record<string, unknown>) =>
      apiFetch(`/modules/ninja-launch-kit/product/kits/${encodeURIComponent(id)}/duplicate`, { method: 'POST', body: JSON.stringify(input) }),
    regenerateProductKit: (id: string, input: Record<string, unknown>) =>
      apiFetch(`/modules/ninja-launch-kit/product/kits/${encodeURIComponent(id)}/regenerate`, { method: 'POST', body: JSON.stringify(input) }),
    productKitAction: (id: string, action: 'archive' | 'restore' | 'undo-delete') =>
      apiFetch(`/modules/ninja-launch-kit/product/kits/${encodeURIComponent(id)}/${action}`, { method: 'POST' }),
    deleteProductKit: (id: string) =>
      apiFetch(`/modules/ninja-launch-kit/product/kits/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    productBrands: () => apiFetch('/modules/ninja-launch-kit/product/brands'),
    createProductBrand: (input: Record<string, unknown>) =>
      apiFetch('/modules/ninja-launch-kit/product/brands', { method: 'POST', body: JSON.stringify(input) }),
    updateProductBrand: (id: string, input: Record<string, unknown>) =>
      apiFetch(`/modules/ninja-launch-kit/product/brands/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }),
    deleteProductBrand: (id: string) =>
      apiFetch(`/modules/ninja-launch-kit/product/brands/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    productExports: () => apiFetch('/modules/ninja-launch-kit/product/exports'),
    exportProductKit: (id: string, input: { format: 'txt' | 'markdown' | 'json'; idempotencyKey: string }) =>
      apiFetch(`/modules/ninja-launch-kit/product/kits/${encodeURIComponent(id)}/exports`, { method: 'POST', body: JSON.stringify(input) }),
    productAccount: () => apiFetch('/modules/ninja-launch-kit/product/account'),
    productAdmin: () => apiFetch('/modules/ninja-launch-kit/product/admin/stats'),
  },
};

export interface ModuleComponentRef {
  slug: string;
  name: string;
  ord: number;
}

export interface ModulesListResponse {
  modules: Array<{
    module: {
      slug: string;
      name: string;
      description: string | null;
      status: string;
      component?: ModuleComponentRef | null;
    };
    unlocked: boolean;
    cta: string;
    planMin?: string;
    status?: string;
  }>;
}

export const modulesApi = {
  list: (): Promise<ModulesListResponse> => apiFetch('/modules') as Promise<ModulesListResponse>,
  get: (slug: string) => apiFetch(`/modules/${slug}`),
  debug: (slug: string, userId?: string) =>
    apiFetch(`/modules/debug/${slug}${userId ? `?user_id=${userId}` : ''}`),
  handoff: (slug: string) =>
    apiFetch(`/modules/${slug}/handoff`, { method: 'POST' }),
  subscribeAddon: (moduleSlug: string) =>
    apiFetch('/billing/addons/subscribe', { method: 'POST', body: JSON.stringify({ moduleSlug }) }),
  cancelAddon: (moduleSlug: string) =>
    apiFetch('/billing/addons/cancel', { method: 'POST', body: JSON.stringify({ moduleSlug }) }),
};

export type CoreSuiteTrialState =
  | 'unavailable'
  | 'verification_required'
  | 'eligible'
  | 'active'
  | 'expired'
  | 'revoked'
  | 'already_used';

export interface CoreSuiteTrialStatus {
  offerCode: string;
  policyVersion: number;
  durationDays: 7;
  durationHours: 168;
  modules: readonly ['tradeflowkit', 'techdeck', 'pulsedesk'];
  featureEnabled: boolean;
  emailVerified: boolean;
  personalTenantId: string | null;
  state: CoreSuiteTrialState;
  startedAt: string | null;
  endsAt: string | null;
  remainingSeconds: number;
}

export const trialApi = {
  status: () => apiFetch('/trials/core-suite') as Promise<{ trial: CoreSuiteTrialStatus }>,
  start: () => apiFetch('/trials/core-suite/start', { method: 'POST' }) as Promise<{ trial: CoreSuiteTrialStatus }>,
};


/** Shared Customer Workspace remains a platform surface. IDs select existing
 * tenant records; every read/write is authorized again by the API. */
export interface CustomerWorkspaceOrganization {
  id: string; name: string; type: string; website: string | null; version: number;
}
export interface CustomerWorkspaceDirectoryContext {
  organizationId: string; siteId: string | null; contactId: string | null; revision: string;
}
export interface CustomerWorkspaceJob {
  id: string; number: number | null; title: string; status: string; version: number;
  customerId: string;
  directoryContext: CustomerWorkspaceDirectoryContext | null;
  handoffBlocker: 'CUSTOMER_CONTEXT_UNAVAILABLE' | null;
}
export interface CustomerWorkspaceList {
  customers: CustomerWorkspaceOrganization[];
  pagination: { limit: number; offset: number; hasMore: boolean };
  sourceModule: 'tradeflowkit';
}
export interface CustomerWorkspaceDetail {
  customer: CustomerWorkspaceOrganization;
  contacts: Array<{ id: string; firstName: string; lastName: string; email: string | null; phone: string | null; title: string | null; version: number; isPrimary: boolean }>;
  sites: Array<{ id: string; name: string; type: string; timezone: string | null; version: number; address: string | null }>;
  selection: { organizationId: string; siteId: string | null; contactId: string | null };
  jobs: CustomerWorkspaceJob[];
  pagination: { hasMoreJobs: boolean; jobsLimit: 100 };
  capabilities: { sourceModule: 'tradeflowkit'; destinationModule: 'snapproofos'; canRequestFieldProof: boolean; readOnly: boolean; handoffBlocker: string | null };
}
export interface CustomerWorkspaceHandoffInput {
  jobId: string;
  expectedSourceVersion: number;
  directoryContext: CustomerWorkspaceDirectoryContext;
  idempotencyKey: string;
}
export interface CustomerWorkspaceRun {
  id: string; status: string; last_error_code?: string | null;
  delivery_status?: string | null; delivery_error_code?: string | null;
}
export interface CustomerWorkspaceRunResult {
  run: CustomerWorkspaceRun;
  links: Array<{ relationship?: string; destination_type?: string; destination_id?: string; destination_deep_link?: string }>;
  events?: unknown[]; compensations?: unknown[];
}
export const customerWorkspaceApi = {
  list: (tenantId: string, input: { search?: string; limit?: number; offset?: number } = {}, signal?: AbortSignal): Promise<CustomerWorkspaceList> => {
    const query = new URLSearchParams();
    if (input.search) query.set('search', input.search);
    if (input.limit !== undefined) query.set('limit', String(input.limit));
    if (input.offset !== undefined) query.set('offset', String(input.offset));
    return apiFetch(`/customer-workspace/customers${query.size ? `?${query}` : ''}`, { signal, headers: { 'X-Tenant-Id': tenantId } });
  },
  detail: (tenantId: string, organizationId: string, input: { siteId?: string | null; contactId?: string | null } = {}, signal?: AbortSignal): Promise<CustomerWorkspaceDetail> => {
    const query = new URLSearchParams();
    if (input.siteId) query.set('siteId', input.siteId);
    if (input.contactId) query.set('contactId', input.contactId);
    return apiFetch(`/customer-workspace/customers/${encodeURIComponent(organizationId)}${query.size ? `?${query}` : ''}`, { signal, headers: { 'X-Tenant-Id': tenantId } });
  },
  requestFieldProof: (tenantId: string, input: CustomerWorkspaceHandoffInput): Promise<{ duplicate: boolean; requeued: boolean; run: CustomerWorkspaceRun }> =>
    apiFetch('/customer-workspace/field-proof', { method: 'POST', headers: { 'X-Tenant-Id': tenantId }, body: JSON.stringify(input) }),
  run: (tenantId: string, runId: string, signal?: AbortSignal): Promise<CustomerWorkspaceRunResult> =>
    apiFetch(`/tenants/${encodeURIComponent(tenantId)}/data-fabric/runs/${encodeURIComponent(runId)}`, { signal, headers: { 'X-Tenant-Id': tenantId } }),
};

export type IndustrySlug = 'church-ops' | 'consignment' | 'permit-warranty' | 'food-truck-ops' | 'hoa-property-management' | 'pet-service-manager';
export type IndustryData = Record<string, string | number | boolean | null>;
export interface IndustryRecord {
  id: string; tenantId: string; kind: string; title: string; status: string; data: IndustryData; version: number; updatedAt: string;
}
export interface IndustryCreate { kind: string; title: string; status?: string; data: IndustryData }
export interface IndustryPatch { title?: string; status?: string; data?: IndustryData }
export const industryOperationsApi = {
  list(slug: IndustrySlug, tenantId: string, after?: string, signal?: AbortSignal): Promise<{ records: IndustryRecord[]; nextCursor: string | null; capabilities?: { manager: boolean;consignmentPricingReview?:boolean;consignmentOwnedIntake?:boolean;consignmentLocationCount?:boolean;consignmentPosReconciliation?:boolean;consignmentPayoutApproval?:boolean;consignmentDonationBatch?:boolean;consignmentSplitCohort?:boolean } }> {
    return apiFetch(`/modules/${slug}/industry-operations${after ? '?after=' + encodeURIComponent(after) : ''}`,
      { headers: { 'X-Tenant-Id': tenantId }, cache: 'no-store', signal });
  },
  create(slug: IndustrySlug, tenantId: string, input: IndustryCreate): Promise<IndustryRecord> {
    return apiFetch(`/modules/${slug}/industry-operations`, { method: 'POST',
      headers: { 'X-Tenant-Id': tenantId }, body: JSON.stringify(input) });
  },
  patch(slug: IndustrySlug, tenantId: string, id: string, input: IndustryPatch & { expectedVersion: number }): Promise<IndustryRecord> {
    return apiFetch(`/modules/${slug}/industry-operations/${encodeURIComponent(id)}`, { method: 'PATCH',
      headers: { 'X-Tenant-Id': tenantId }, body: JSON.stringify(input) });
  },
};

export interface FoodRegisterDrawer { id: string; floatCents: number; closedAt: string | null; stationId?:string; cashierId?:string; openedAt?:string }
export type FoodCashInputPresetReview={stationId:string;currentActorId:string;revision:number;amounts:number[];configured:boolean;canManage:boolean};
export type FoodCashInputPresetInput={expectedActorId:string;expectedRevision:number;amounts:number[];reviewed:true};
export type FoodCashInputPresetReceipt={stationId:string;actorId:string;commandId:string;revision:number;input:FoodCashInputPresetInput;recordedAt:string};
export type FoodOpeningFloatPlanReview={stationId:string;currentActorId:string;revision:number;counts:number[]|null;configured:boolean;canManage:boolean};
export type FoodOpeningFloatPlanInput={expectedActorId:string;expectedRevision:number;counts:number[];reviewed:true};
export type FoodOpeningFloatPlanReceipt={stationId:string;actorId:string;commandId:string;revision:number;input:FoodOpeningFloatPlanInput;recordedAt:string};
export type FoodRegisterStationLabelReview={stationId:string;label:string;actorId:string;revision:number;canRename:boolean};
export type FoodRegisterStationLabelInput={expectedActorId:string;expectedLabel:string;expectedRevision:number;label:string;reviewed:true};
export type FoodRegisterStationLabelReceipt={stationId:string;actorId:string;commandId:string;revision:number;input:FoodRegisterStationLabelInput;recordedAt:string};
export type FoodRegisterCashierReview={id:string;label:string;cashierId:string|null;revision:number;activeDrawer:boolean};
export type FoodRegisterCashierAssignmentInput={expectedCashierId:string|null;expectedRevision:number;cashierId:string;reason:string;reviewed:true};
export type FoodRegisterCashierAssignmentReceipt={stationId:string;actorId:string;commandId:string;revision:number;input:FoodRegisterCashierAssignmentInput;recordedAt:string};
export type FoodOfflineIncidentState='locate-original-device'|'device-unavailable'|'awaiting-signed-reconciliation'|'review-native-result';
export type FoodOfflineIncidentInput={expectedActorId:string;grantId:string;basis:string;previousId:string|null;state:FoodOfflineIncidentState;note:string;reviewed:true};
export type FoodOfflineIncidentEntry=Omit<FoodOfflineIncidentInput,'reviewed'|'expectedActorId'>&{id:string;stationId:string;drawerId:string;actorId:string;recordedAt:string;sourceState:'pending'|'native-batch-recorded'};
export type FoodOfflineIncidentDesk={stationId:string;drawerId:string;actorId:string;grant:{grantId:string;createdAt:string;expiresAt:string;reconciledAt:string|null;sourceState:'pending'|'native-batch-recorded'}|null;
 basis:string|null;canReview:boolean;entries:FoodOfflineIncidentEntry[]};
export interface FoodRegisterStation {
  id:string; label:string; assignedToYou:boolean; activeDrawer:FoodRegisterDrawer|null; cashierId?:string;
  /** Present only for eligible staff at a selected pickup pilot station. */
  pickupDisplayAvailable?:true;
  /** Present only for an independently opted-in customer status pilot. */
  customerStatusAvailable?:true;
  quickPickWritesAvailable?:true;
}
export type FoodRegisterPrepLane = 'hot' | 'cold';
export type FoodCustomerPickupGrant={grantId:string;expiresAt:string;state:'issued'|'revoked'};
export type FoodQuickPickBadge=import('@operatoros/sdk/food-register-pricing').RegisterQuickPickBadge;
export interface FoodRegisterItem {
  id: string; name: string; allergyNotes: string; prepLane?: FoodRegisterPrepLane; quickPickBadge?:FoodQuickPickBadge;
  variants: { id: string; name: string; priceCents: number }[];
  modifierGroups: { id: string; name: string; minimum: number; maximum: number;
    options: { id: string; name: string; cents: number }[] }[];
}
type FoodModifierSnapshot={name:string;minimum:number;maximum:number;options:{id:string;name:string;cents:number}[]};
export type FoodModifierReview={base:string|null;draftId:string;digest:string;changeCount:number;canPublishReviewed:boolean;
  changes:{itemId:string;groupId:string;itemName:string;before:FoodModifierSnapshot|null;after:FoodModifierSnapshot|null}[]};
export interface FoodRegisterMenuDefinition {
  label:string; favoriteItemIds:string[]; taxBasisPoints:number; items:FoodRegisterItem[]; effectiveAt:string|null;
}
export type FoodRegisterItemAvailability = {itemId:string;soldOut:boolean;revision:number;countedUnits?:number;countedAt?:string};
export type FoodFleetAvailabilityInput={reviewed:true;entries:{stationId:string;expectedMenuId:string;itemId:string;revision:number;soldOut:boolean}[]};
export type FoodFleetAvailabilityReceipt={commandId:string;actorId:string;input:FoodFleetAvailabilityInput;items:FoodFleetAvailabilityInput['entries']};
export type FoodRegisterPriceRevisionInput={baseMenuId:string;reviewed:true;changes:{itemId:string;variantId:string;previousCents:number;priceCents:number}[]};
export type FoodRegisterPriceRevisionReceipt={commandId:string;baseMenuId:string;stationId:string;changes:FoodRegisterPriceRevisionInput['changes'];menu:Omit<FoodRegisterMenu,'availability'>};
export type FoodRegisterAvailabilityBatchInput={expectedMenuId:string;reviewed:true;entries:{itemId:string;revision:number;soldOut:boolean}[]};
export type FoodRegisterAvailabilityBatchReceipt={commandId:string;stationId:string;actorId:string;input:FoodRegisterAvailabilityBatchInput;items:{itemId:string;soldOut:boolean;revision:number}[]};
export type FoodRegisterAvailabilityCommand = {expectedMenuId:string;soldOut:boolean;revision:number;commandId:string;countedUnits?:number};
export interface FoodRegisterMenu {
  id:string; effectiveAt:string; definition:FoodRegisterMenuDefinition; availability:FoodRegisterItemAvailability[];
}
export interface FoodRegisterSelection { itemId: string; variantId: string; quantity: number; modifierIds: string[] }
export type FoodRegisterStopBinding={stopId:string;planRevision:number;windowStart:string;windowEnd:string};
export type FoodRegisterNativeAvailability={stationId:string;stop:FoodRegisterReviewedStop|null;snapshotAt:string;
  caps:{itemId:string;allowance:number;used:number;remaining:number}[]|null;windows:FoodPickupWindowOccupancy[]|null};
export type FoodRegisterReviewedStop=FoodRegisterStopBinding&{title:string;menuId:string};
export interface FoodRegisterOrderInput {
  expectedMenuId: string; stopMenu?:FoodRegisterStopBinding; channel: 'walk-up' | 'pickup'; note: string; tipCents: number; lines: FoodRegisterSelection[];
}
export type FoodHeldCorrectionInput={expectedVersion:number;reason:string;expectedTotalCents:number;replacement:FoodRegisterOrderInput};
export type FoodHeldCorrectionIdentity={originalId:string;stationId:string;drawerId:string;actorId:string;expectedVersion:number};
export type FoodHeldCorrectionRecorded=FoodHeldCorrectionIdentity&{state:'replaced';replacementId:string;replacementTotalCents:number;inputHash:string;reason:string;voidedAt:string};
export type FoodHeldCorrectionCancelled=FoodHeldCorrectionIdentity&{state:'cancelled';commandId:string};
export type FoodHeldCorrection=FoodHeldCorrectionRecorded|FoodHeldCorrectionCancelled|{state:'unavailable';originalId:string;stationId:string;drawerId:string}|{
  state:'ready';originalId:string;stationId:string;drawerId:string;version:number;input:FoodRegisterOrderInput;quote:FoodRegisterQuote};
export interface FoodRegisterQuote {
  subtotalCents?:number;
  totalCents: number; taxCents: number; tipCents: number; discountCents?:number; compLineIndex?:number; discountRequestId?:string;
  lines: { name: string; quantity: number; lineCents: number; variantName?: string; prepLane?:FoodRegisterPrepLane;
    modifiers?: { name: string; cents: number }[] }[];
}
export interface FoodRegisterOrder {
  id: string; version: number; remainingCents: number; quote: FoodRegisterQuote; channel: FoodRegisterOrderInput['channel']; voidedAt: string | null; stopMenu?:FoodRegisterStopBinding; discountSplitAllowed?:true;
}
export interface FoodRegisterCashCommand { operationId: string; expectedVersion: number; receivedCents: number }
export type FoodRegisterVoidRequest={id:string;requesterId:string;requestedAt:string;status:'pending'|'approved'|'declined'|'stale';canReview:boolean;canDecline:boolean;stationId:string;drawerId:string;orderId:string;
  totalCents:number;expectedVersion:number;basis:string;reason:string;managerId?:string;decisionReason?:string;decidedAt?:string;
  voidReceipt?:{orderId:string;version:number;voidedAt:string;actorId:string;reason:string}};
export type FoodRegisterDiscountRequest={id:string;requesterId:string;requesterName:string;status:'pending'|'approved'|'declined'|'stale';canReview:boolean;requestedAt:string;
  stationId:string;drawerId:string;orderId:string;expectedVersion:number;amountCents:number;subtotalCents:number;taxCents:number;totalCents:number;
  reason:string;managerId?:string;decidedAt?:string;declineReason?:string;compLineIndex?:number;compLineName?:string;compVariantName?:string|null};
export type FoodStationDiscountQueue={stationId:string;actorId:string;truncated:boolean;requests:(FoodRegisterDiscountRequest&{sourceState:'current'|'changed'|'drawer-closed'|'offline-held'|'unavailable';canDecline:boolean})[]};
export type FoodRegisterDiscountCandidate={orderId:string;version:number;subtotalCents:number;taxCents:number;totalCents:number;limitCents:number;
  compLines?:{index:number;name:string;variantName:string|null;amountCents:number}[];discountRequest?:FoodRegisterDiscountRequest};
type FoodRegisterApprovalBase={reason:string;expectedVersion:number};
export type FoodRegisterDiscountCommand=FoodRegisterApprovalBase & {expectedActorId?:string} & ({amountCents:number;requestId?:string}|{compLineIndex:number;requestId?:string});
export type FoodRegisterDiscountAudit=FoodRegisterApprovalBase & {amountCents:number;id:string;orderId:string;actorId:string|null;approvedAt:string;
  version:number;originalQuote:FoodRegisterQuote;discountedQuote:FoodRegisterQuote};
export interface FoodRegisterCashResult { drawerId:string; orderId:string; operationId:string; receiptId:string|null;
  version:number; receivedCents:number; appliedCents:number; remainingCents:number; changeCents:number }
export type FoodPartialCashOrder={stationId:string;drawerId:string;orderId:string;version:number;totalCents:number;remainingCents:number;
  appliedCents:number;initialVersion?:2;installments:{operationId:string;version:number;receivedCents:number;appliedCents:number;remainingCents:number;postedAt:string}[]};
export type FoodPartialCashQueue={drawerId:string;orders:FoodPartialCashOrder[];more:boolean};
export type FoodRegisterCashReadback={stationId:string;drawerId:string;orderId:string;operationId:string}&
  ({state:'recorded';result:FoodRegisterCashResult}|{state:'absent';version:number;remainingCents:number;drawerOpen:boolean;voided:boolean;discounted:boolean;discountSplitAllowed?:true});
export interface FoodRegisterReceiptSummary { id: string; orderId: string; totalCents: number }
export type FoodRegisterDrawerReceiptSummary=FoodRegisterReceiptSummary&{drawerId:string;stationId:string;issuedAt:string};
export interface FoodRegisterReceipt extends FoodRegisterReceiptSummary {
  drawerId:string; stationId:string; issuedAt:string; channel:'walk-up'|'pickup';
  quote: FoodRegisterQuote; tenders: { receivedCents: number; appliedCents: number; changeCents: number }[];
}
export type FoodReceiptHistoryQuery={from:string;through:string;item?:string;drawerId?:string};
export type FoodReceiptHistorySummary=FoodRegisterDrawerReceiptSummary&{closed:boolean;channel:'walk-up'|'pickup'};
export type FoodStationReceiptLookup={receipt:FoodRegisterReceipt;cashRefund:{status:'none'|'partial'|'full';refundedCents:number;recordedCashAfterRefundsCents:number}|null};
export type FoodVoidReviewInput={basis:string;outcome:'confirmed_unpaid'|'followup_required';sourceRef:string;internalOnly:true};
export type FoodVoidReview={id:string;reason:string|null;voidedAt:string;basis:string|null;status:'awaiting_review'|'reviewed'|'mismatched';
  canReview:boolean;review:{basis:string|null;outcome:FoodVoidReviewInput['outcome'];sourceRef:string|null;reviewedAt:string}|null};
export type FoodSafeDrop={id:string;amountCents:number;movedAt:string;evidence:{sourceRef:string;acceptedAt:string}|null;canAccept:boolean};
export type FoodSafeDropCommandReceipt={actorId:string;stationId:string;drawerId:string;movementId:string;commandId:string;amountCents:number;movedAt:string;state:'matched'|'absent';evidence:FoodSafeDrop['evidence']};
export type FoodSafeDropInput={sourceRef:string;amountCents:number;movedAt:string;independentlyReceived:true;expectedActorId?:string};
export type FoodSafeDropHandoffSummary={drawerId:string;sealedAt:string;recordedDrops:number;receivedDrops:number;waitingDrops:number;
  recordedCents:number;receivedCents:number;waitingCents:number};
export type FoodShiftDiscrepancyOutcome='explained'|'followup_required';
export type FoodShiftDiscrepancyInput={revision:number;basisDigest:string;outcome:FoodShiftDiscrepancyOutcome;reason:string;sourceRef:string|null;reviewed:true};
export type FoodShiftDiscrepancyClose={closeAt:string;openingFloatCents:number;appliedCashCents:string;movementNetCents:string;
  refundedCashCents:string;expectedCents:string;countedCents:number;varianceCents:string};
export type FoodShiftDiscrepancyReview={drawerId:string;stationId:string;basisDigest:string;revision:number;outcome:FoodShiftDiscrepancyOutcome;reason:string;sourceRef:string|null;
  reviewedBy:string|null;reviewedAt:string;frozenClose:FoodShiftDiscrepancyClose};
export type FoodShiftDiscrepancy={basisDigest:string;close:FoodShiftDiscrepancyClose;operator:{id:string|null;name:string|null};
  nonzero:boolean;canReview:boolean;revision:number;reviews:FoodShiftDiscrepancyReview[]};
export interface FoodRegisterClose { countedCents: number; expectedCents: number; varianceCents: number; movementNetCents: number; refundedCashCents:number }
export interface FoodRegisterCloseReceipt extends FoodRegisterClose {drawerId:string;closedAt:string;openingFloatCents:number;appliedCashCents:number}
export interface FoodRegisterRefundInput { amountCents:number; reason:string }
export interface FoodRegisterRefund extends FoodRegisterRefundInput {
  id:string; receiptId:string; recordedAt:string; recordedBy:string|null;
}
export type FoodCashRefundRequestInput={amountCents:number;reason:string;basis:string;expectedActorId?:string};
export type FoodCashRefundDecisionInput={basis:string;outcome:'record-returned-cash'|'decline';reason:string;physicallyReturned:boolean;expectedActorId?:string};
export type FoodCashRefundRequest=FoodCashRefundRequestInput&{id:string;requesterId:string;requestedAt:string;status:'pending'|'recorded'|'declined';canRecord:boolean;canDecline:boolean;stationId:string;drawerId:string;receiptId:string;totalCents:number;refundedCents:number;managerId?:string;decisionReason?:string;decidedAt?:string;refund?:{id:string;amountCents:number;reason:string;receiptId:string;recordedBy:string;recordedAt:string}};
export type FoodStationRefundQueue={stationId:string;requests:(FoodCashRefundRequest&{sourceState:'current'|'changed'|'drawer-closed-or-held'|'unavailable'})[];truncated:boolean};
export type FoodCashRefundRequestDesk={currentActorId:string;totalCents:number;refundedCents:number;basis:string;open:boolean;canRequest:boolean;request:FoodCashRefundRequest|null};
export interface FoodRegisterRefundPage {
  splitEvidenceAvailable?:true;
  refunds:FoodRegisterRefund[]; totalRefundedCents:number; remainingRefundableCents:number; canRecord:boolean; nextCursor:string|null;
}
export interface FoodRegisterShift extends FoodRegisterClose { drawerId:string; openedAt:string; closedAt:string; offlineRecoveryAvailable?:true }
export interface FoodRegisterMovementInput { kind: 'pay-in'|'pay-out'|'drop'; amountCents: number; reason: string }
export interface FoodRegisterMovementAudit extends FoodRegisterMovementInput {
  id:string; actorName:string|null; actorId:string|null; movedAt:string;
}

export type FoodStockUnit='g'|'mL'|'each';
export type FoodPrepPlanLine={itemId:string;variantId:string;quantity:number;modifierIds?:string[]};
export type FoodPrepRunMeasurementInput={planBasis:string;outputs:{lineNo:number;quantity:number}[];consumed:{ingredientId:string;unit:FoodStockUnit;quantity:number}[];note:string;measuredOnly:true};
export type FoodPrepRunMeasurement={id:string;recordedAt:string;actorId:string;note:string;outputs:{lineNo:number;quantity:number;planned:number;variance:number}[];
  ingredients:{ingredientId:string;unit:FoodStockUnit;expected:number;measured:number;variance:number}[]};
export type FoodPrepRunCancelInput={planBasis:string;reason:string;notStarted:true};
export type FoodPrepCostSources={stationId:string;menuId:string;basis:string;observedAt:string;status:'available'|'missing_sources'|'unavailable';ingredients:{ingredientId:string;name:string;unit:FoodStockUnit;required:number;sources:{id:string;sourceRef:string;purchaseDate:string;netCents:number;netQuantity:number;unit:FoodStockUnit;estimatedCents:string}[]}[]};
export type FoodPrepRunCancellation={id:string;stationId:string;planId:string;actorId:string;input:FoodPrepRunCancelInput;recordedAt:string};
export type FoodPrepRun={id:string;stationId:string;actorId:string;reference:string;basis:string;snapshot:FoodPrepIngredientPlan;createdAt:string;measurement?:FoodPrepRunMeasurement|null;cancellation?:FoodPrepRunCancellation};
export type FoodPrepIngredientPlan={stationId:string;menuId:string;observedAt:string;basis?:string;status:'coverage_unknown'|'balance_unknown'|'recorded_balances';
  lines:(FoodPrepPlanLine & {name:string;variantName:string;recipeId:string|null;recipeRevision:number|null;status:'covered'|'missing_recipe'|'unsupported_modifiers'|'quantity_limit';recipeKind?:'base'|'exact_modifier';components?:{ingredientId:string;unit:FoodStockUnit;quantity:number}[]})[];
  ingredients:{ingredientId:string;name:string;unit:FoodStockUnit;required:number;onHand:number|null;revision:number|null;shortage:number|null}[]};
export type FoodPaidWasteMeasurement={ingredientId:string;unit:FoodStockUnit;revision:number;quantity:number};
export type FoodPaidWasteInput={basis:string;reason:string;additionalOnly:true;measurements:FoodPaidWasteMeasurement[]};
export type FoodPaidWasteSaved=Omit<FoodPaidWasteInput,'additionalOnly'|'measurements'>&{commandId:string;stationId:string;drawerId:string;receiptId:string;orderId:string;actorId:string;recordedAt:string;
  measurements:(FoodPaidWasteMeasurement&{name:string;movementId:string;originalQuantity:number;priorOnHand:number;onHand:number})[]};
export type FoodPaidWasteReview={state:'unavailable';receiptId:string;usageStatus:string}|{state:'recorded';receiptId:string;saved:FoodPaidWasteSaved}|{
  state:'ready';stationId:string;drawerId:string;receiptId:string;orderId:string;paidAt:string;basis:string;
  ingredients:{ingredientId:string;name:string;unit:FoodStockUnit;originalQuantity:number;saleMovementId:string;saleRevision:number;saleOnHand:number;onHand:number|null;revision:number}[]};
export type FoodPurchaseCostEvidence={commandId:string;unit:FoodStockUnit;purchaseDate:string;sourceRef:string;netCents:number;netQuantity:number};
export type FoodReceiptCostBatchInput={reviewedSource:true;entries:(Omit<FoodPurchaseCostEvidence,'commandId'>&{ingredientId:string;consumedQuantity:number})[]};
export type FoodReceiptCostBatchReceipt={commandId:string;stationId:string;drawerId:string;receiptId:string;actorId:string;input:FoodReceiptCostBatchInput;components:{ingredientId:string;evidence:FoodPurchaseCostEvidence&{recordedAt:string;recordedBy:string}}[]};
export type FoodReceiptConfigurationCost={stationId:string;drawerId:string;receiptId:string;status:'unavailable'|'missing_evidence'|'complete';estimatedCents:string|null;configurations:{itemId:string;variantId:string;name:string;variantName:string;modifierIds:string[];quantity:number;estimatedCents:string|null;averagePortionCents:string|null}[]};
export type FoodPurchaseCostEstimate={status:'untracked'|'missing_evidence'|'complete';estimatedCents:string|null;reason?:string;
  components:{ingredientId:string;name:string;unit:FoodStockUnit;quantity:number;estimatedCents:string|null;
    evidence:(FoodPurchaseCostEvidence & {recordedAt:string;recordedBy:string|null})|null}[]};
export type FoodReorderDraft={stockRevision:number;targetQuantity:number;sourceRef:string;note:string};
export type FoodReorderWorksheet=FoodReorderDraft & {worksheetId:string;ingredientLabel:string;unit:FoodStockUnit;physicalCountId:string;
  countedAt:string;countedQuantity:number;onHand:number;lowStockAt:number;reorderQuantity:number;createdAt:string;
  reviewId?:string|null;reviewedAt:string|null;reviewReason:string|null;status:'draft'|'reviewed'|'stale'};
export type FoodReorderDeliveryBatchLine={ingredientId:string;worksheetId:string;name:string;sourceRef:string;reviewId:string;basis:string;unit:FoodStockUnit;plannedQuantity:number;currentRevision:number;currentOnHand:number|null;canReceive:boolean;received:number;remaining:number;cancelled:boolean};
export type FoodReorderDeliveryBatchDesk={entries:FoodReorderDeliveryBatchLine[];nextCursor:string|null};
export type FoodReorderDeliveryBatchInput={entries:{ingredientId:string;worksheetId:string;input:FoodReorderDeliveryInput}[];reviewed:true};
export type FoodReorderDeliveryBatchReceipt={id:string;stationId:string;actorId:string;input:FoodReorderDeliveryBatchInput;receipts:FoodReorderDelivery[]};
export type FoodReorderDeliveryInput={basis:string;stockRevision:number;quantity:number;netCents:number;purchaseDate:string;sourceRef:string;witnessed:true};
export type FoodReorderDelivery=Omit<FoodReorderDeliveryInput,'witnessed'>&{id:string;worksheetId:string;reviewId:string;stationId:string;ingredientId:string;actorId:string;
  unit:'g'|'mL'|'each';plannedQuantity:number;receivedBefore:number;receivedAfter:number;remaining:number;movementId:string;receivedAt:string;onHand:number;movementRevision:number};
export type FoodReorderDeliveryDesk={worksheetId:string;reviewId:string;basis:string;unit:'g'|'mL'|'each';plannedQuantity:number;currentRevision:number;currentOnHand:number|null;
  canReceive:boolean;receipts:FoodReorderDelivery[];received:number;remaining:number;cancellation:FoodReorderDeliveryCancellation|null};
export type FoodReorderDeliveryCancellationInput={basis:string;expectedReceived:number;expectedRemaining:number;reason:string;confirmed:true};
export type FoodReorderDeliveryCancellation=Omit<FoodReorderDeliveryCancellationInput,'confirmed'>&{id:string;worksheetId:string;reviewId:string;stationId:string;ingredientId:string;actorId:string;
  unit:'g'|'mL'|'each';plannedQuantity:number;cancelledAt:string;deliveryIds:string[]};
export type FoodReorderDesk={current:{unit:FoodStockUnit;name:string;onHand:number|null;lowStockAt:number|null;revision:number};
  eligible:boolean;basis:{id:string;countedAt:string;countedQuantity:number}|null;more:boolean;worksheets:FoodReorderWorksheet[]};
export type FoodStockIngredientInput={name:string;unit:FoodStockUnit;lowStockAt:number|null};
export type FoodWasteReview={from:string;through:string;ingredientCount:string;ingredients:{
  ingredientId:string;name:string;unit:FoodStockUnit;wastedQuantity:string;entries:string;lastRecordedAt:string;
  onHand:number|null;lowStockAt:number|null;lowStock:boolean;
}[]};
export type FoodStockIngredient=FoodStockIngredientInput & {id:string;onHand:number|null;revision:number;createdBy:string|null};
export type FoodStockCountBatchInput={reason:string;physicallyCounted:true;measurements:{ingredientId:string;unit:FoodStockUnit;revision:number;priorOnHand:number|null;quantity:number}[]};
export type FoodStockCountBatchReceipt={commandId:string;stationId:string;actorId:string;input:FoodStockCountBatchInput;movements:(FoodStockCountBatchInput['measurements'][number]&{movementId:string;name:string;onHand:number;delta:number;recordedAt:string})[]};
export type FoodStockWasteBatchInput={reason:string;additionalOnly:true;measurements:{ingredientId:string;unit:FoodStockUnit;revision:number;quantity:number}[]};
export type FoodStockWasteBatchReceipt={commandId:string;stationId:string;actorId:string;input:FoodStockWasteBatchInput;movements:(FoodStockWasteBatchInput['measurements'][number]&{movementId:string;name:string;onHand:number;recordedAt:string})[]};
export type FoodStockMovementInput={kind:'count'|'receive'|'waste';quantity:number;revision:number;reason:string};
export type FoodStockMovement=Omit<FoodStockMovementInput,'kind'> & {
  kind:FoodStockMovementInput['kind']|'sale';id:string;delta:number;onHand:number;recordedBy:string|null;recordedAt:string;
};
export type FoodSaleUsageStatus='deducted'|'missing_recipe'|'unsupported_modifiers'|'quantity_limit'|'offline_untracked'|
  'no_accepted_snapshot'|'uncounted_stock'|'insufficient_stock'|'ingredient_changed';
export type FoodSaleUsageEntry={receiptId:string;status:FoodSaleUsageStatus;recordedAt:string};
export type FoodExceptionRecountIngredient={ingredientId:string;name:string;unit:FoodStockUnit;requiredQuantity:number;onHand:number|null;revision:number};
export type FoodExceptionRecountPlan={receiptId:string;state:'countable'|'unavailable';usageStatus:FoodSaleUsageStatus;ingredients:FoodExceptionRecountIngredient[]};
export type FoodExceptionCount={ingredientId:string;unit:FoodStockUnit;revision:number;quantity:number};
export type FoodExceptionRecountInput={confirmed:true;counts:FoodExceptionCount[]};
export type FoodExceptionRecountRecorded={state:'recorded';receiptId:string;commandId:string;counts:(FoodExceptionCount & {movementId:string})[]};
export type FoodExceptionRecountReceipt=FoodExceptionRecountRecorded|{state:'not_recorded';receiptId:string;commandId:string};
export type FoodStopLedgerDrawer={id:string;stationLabel:string;closedAt:string;revision:number};
export type FoodStopLedgerState='no_drawers'|'no_sales'|'refund_allocation_unknown'|'cash_unreconciled'|
  'drawer_variance'|'direct_costs_missing'|'needs_review'|'reviewed';
export type FoodStopItemTrace={stopId:string;state:'receipt_limit'|'uncertain'|'refunds_unallocated'|'reviewed'|'stop_unreviewed';
  register:{grossCents:number|null;refundCents:number|null;netAfterRefundsCents:number|null};
  taxCents:number|null;tipCents:number|null;receiptCount:number;unknownReceipts:number;groupCount?:number;
  rows:{stationId:string;stationLabel:string;menuId:string;itemId:string;variantId:string;name:string;variantName:string;
    quantity:number;receipts:number;missingPrice:number;missingCost:number;beforeTaxTipsCents:string|null;ingredientCents:string|null;
    contributionCents:string|null}[]};
export type FoodStopItemTraceKey=Pick<FoodStopItemTrace['rows'][number],'stationId'|'menuId'|'itemId'|'variantId'>;
export type FoodStopItemEvidence={stopId:string;state:FoodStopItemTrace['state'];evidence:null|{
  key:FoodStopItemTraceKey;receiptCount:number;rows:{receiptId:string;quantity:number;beforeTaxTipsCents:string|null;
    ingredientCents:string|null;contributionCents:string|null}[]}};
export type FoodStopItemReceiptDetail={stopId:string;key:FoodStopItemTraceKey;receipt:FoodRegisterReceipt&{menuId:string};
  refunds:{id:string;amountCents:number;recordedAt:string}[];refundCategoryEvidence:{itemsCents:number;taxCents:number;tipCents:number}|null;reviewed:boolean;reviewBasis:string;
  item:{name:string;variantName:string;quantity:number;originalCents:string|null;itemRefundCents:number|null;netCents:string|null;ingredientCents:string|null;contributionCents:string|null;
    components:{ingredientId:string;currentName:string|null;unit:string;quantity:number;costCents:string;netCents:number;netQuantity:number;sourceRef:string;purchaseDate:string}[]|null}};
export type FoodStationPairInput={left:string;right:string;from:string;through:string};
export type FoodStationPair={state:'choose_stops'|'reviewed'|'withheld';window:{from:string;through:string};
  identityFailure:'identity_conflict'|'receipt_limit'|null;left:FoodStationPairColumn;right:FoodStationPairColumn};
type FoodStationPairColumn={station:FoodStopComparison['station'];candidates:FoodStopComparison['candidates'];truncated:boolean;
  rows:Pick<FoodStopComparison['rows'][number],'id'|'title'|'localDate'|'status'|'drawerCount'>[];totals:FoodStopComparison['totals']};
export type FoodStopComparisonFilter={stationId:string;from:string;through:string};
export type FoodStopCompareCandidate={id:string;title:string;localDate:string};
type FoodStopCompareBreakdown<T>={originalItemSalesCents:T;originalTaxCents:T;originalTipCents:T;refundItemCents:T;refundTaxCents:T;refundTipCents:T;foodCents:T;laborCents:T;feesCents:T};
type FoodStopCompareCash<T>={grossCents:T;refundCents:T;netAfterRefundsCents:T;beforeTaxAndTipsCents:T;taxCents:T;tipCents:T};
export type FoodStopComparison={state:'choose_stops'|'reviewed'|'withheld';station:{id:string;label:string};window:{from:string;through:string};
  candidates:FoodStopCompareCandidate[];truncated:boolean;totals:(FoodStopCompareCash<string>&FoodStopCompareBreakdown<string>&{reviewedContributionCents:string})|null;
  rows:(FoodStopCompareCandidate & {status:'reviewed'|'other_station'|'refunds_unallocated'|'needs_review'|'overlap';
    cash:FoodStopCompareCash<number|null>|null;drawerCount:number;separatelyRecordedRefundCents:number|null;reviewedContributionCents:number|null;costBreakdown:FoodStopCompareBreakdown<number>|null})[]};
export type FoodStopLedgerReport={
  refundCategories?:{itemsCents:number;taxCents:number;tipCents:number;refundCount:number};
  links:FoodStopLedgerDrawer[];state:FoodStopLedgerState;basisDigest:string;contributionCents:number|null;
  cash:{grossCents:number|null;refundCents:number|null;netAfterRefundsCents:number|null;beforeTaxAndTipsCents:number|null;
    taxCents:number|null;tipCents:number|null;receipts:number;recipeCoveredReceipts:number;varianceDrawers:number};
  costs:{foodCents:number|null;laborCents:number|null;feesCents:number|null};
  review:{id:string;reviewedAt:string}|null;
};
export type FoodStopLedgerExport={tenantId:string;stopId:string;report:FoodStopLedgerReport};
export type FoodModifierRecipeInput={itemId:string;variantId:string;modifierIds:string[];baseRecipeId:string|null;completeRecipe:true;ingredients:{ingredientId:string;quantity:number}[]};
export type FoodModifierRecipe=Omit<FoodModifierRecipeInput,'ingredients'|'completeRecipe'>&{id:string;stationId:string;menuId:string;actorId:string;revision:number;publishedAt:string;ingredients:{ingredientId:string;unit:FoodStockUnit;quantity:number}[]};
export type FoodRecipeLine={ingredientId:string;quantity:number};
export type FoodRecipeInput={baseRecipeId:string|null;itemId:string;variantId:string;ingredients:FoodRecipeLine[];batchYield?:number};
export type FoodRecipe=Omit<FoodRecipeInput,'ingredients'|'batchYield'> & {id:string;menuId:string;revision:number;publishedBy:string|null;publishedAt:string;batchYield:number;
  ingredients:Array<FoodRecipeLine & {name:string;unit:FoodStockUnit}>};
export type FoodKitchenLane = {stationId:string;label:string;lane:FoodRegisterPrepLane};
export type FoodKitchenCursor = {drawerId:string;orderId:string};
export type FoodKitchenAssignment = {staffId:string|null;revision:number};
export type FoodKitchenStaffSwapReview={stationId:string;actorId:string;hot:FoodKitchenAssignment&{name:string|null};cold:FoodKitchenAssignment&{name:string|null};canSwap:boolean};
export type FoodKitchenStaffSwapInput={expectedActorId:string;hot:{staffId:string;revision:number};cold:{staffId:string;revision:number};reason:string;reviewed:true};
export type FoodKitchenStaffSwapReceipt={stationId:string;actorId:string;commandId:string;input:FoodKitchenStaffSwapInput;hot:{staffId:string;revision:number};cold:{staffId:string;revision:number};recordedAt:string};
export type FoodKitchenState = 'active'|'ready'|'offline-review';
export type FoodKitchenCommand = {action:'ready'|'recall'|'send-offline-to-prep'|'mark-offline-fulfilled';revision:number;commandId:string;expectedActorId?:string};
export type FoodPackingChoice={bags:'standard'|'separate';utensils:'not_specified'|'include'|'omit'};
export type FoodPackingState=FoodPackingChoice&{revision:number;recordedAt:string};
export type FoodPackingInput=FoodPackingChoice&{expectedActorId:string;expectedRevision:number;reviewed:true};
export type FoodPackingDesk={stationId:string;drawerId:string;receiptId:string;orderId:string;currentActorId:string;canEdit:boolean;current:FoodPackingState|null};
export type FoodPackingReceipt={commandId:string;actorId:string;stationId:string;drawerId:string;orderId:string;receiptId:string;revision:number;input:FoodPackingInput;recordedAt:string};
export type FoodExpoLine={name:string;variantName:string;quantity:number;allergyNotes:string;modifiers:string[]};
export type FoodExpoAssembly={id:string;stationId:string;drawerId:string;orderId:string;receiptId:string;basis:string;actorId:string;assembledAt:string;
  lanes:{lane:FoodRegisterPrepLane;revision:number;readyAt:string}[]};
export type FoodExpoBatchEntry={drawerId:string;orderId:string;commandId:string;basis:string;observed:true};
export type FoodExpoWalkUpHandoff={id:string;stationId:string;drawerId:string;orderId:string;receiptId:string;assemblyId:string|null;basis:string;actorId:string;handedOffAt:string};
export type FoodCashierWalkUpDesk={stationId:string;drawerId:string;receiptId:string;orderId:string;currentActorId:string;state:'handed-off'|'assembled'|'counter-ready'|'preparing'|'unavailable';basis:string|null;assemblyId:string|null;handedOffAt:string|null};
export type FoodExpoWalkUpInput={basis:string;assemblyId:string|null;expectedActorId:string;observedHandoff:true};
export type FoodExpoOrder={stationId:string;drawerId:string;orderId:string;receiptId:string;paidAt:string;channel:string;basis:string|null;
  status:'preparing'|'review-required'|'refunded'|'pickup-ended'|'assembled'|'ready-to-assemble';previous:FoodExpoAssembly|null;packing?:FoodPackingState;walkUpHandoff:FoodExpoWalkUpHandoff|null;canWalkUpHandoff:boolean;
  lanes:{lane:FoodRegisterPrepLane;lines:FoodExpoLine[];revision:number|null;readyAt:string|null;state:'review-required'|'offline-review'|'preparing'|'ready'}[];counterItems:FoodExpoLine[]};
export type FoodKitchenActionReceipt = FoodKitchenCursor & Pick<FoodKitchenTicket,'revision'|'readyAt'>
  & Pick<FoodKitchenCommand,'action'|'commandId'> & {stationId:string;lane:FoodRegisterPrepLane;actorId?:string};
export type FoodKitchenReceiptState=(FoodKitchenActionReceipt & {actorId:string;state:'recorded'})| (Omit<FoodKitchenActionReceipt,'readyAt'> & {actorId:string;state:'not_recorded'});
export type FoodKitchenExpediteAction='request'|'approve'|'withdraw';
export type FoodKitchenExpediteInput={action:FoodKitchenExpediteAction;ticketRevision:number;revision:number;commandId:string;reason:string};
export type FoodKitchenExpediteEvent={revision:number;ticketRevision:number;action:FoodKitchenExpediteAction;actorId:string|null;reason:string;actedAt:string};
export type FoodKitchenExpedite={eligible:boolean;canApprove:boolean;revision:number;ticketRevision:number;
  current:FoodKitchenExpediteEvent|null;audit:FoodKitchenExpediteEvent[]};
export type FoodKitchenPickupWindow={state:'recorded'|'historical';start:string;end:string;date:string;timezone:string;localStart:string;localEnd:string}|
  {state:'unassigned'|'review_required'};
export type FoodKitchenDelayReason='ingredient_wait'|'equipment_wait'|'prep_capacity'|'order_clarification'|'other_delay';
export type FoodKitchenDelayInput={commandId:string;ticketRevision:number;expectedDelayId:string|null;action:'report'|'clear';reason:FoodKitchenDelayReason|null};
export type FoodKitchenDelayNextAction='hold_for_ingredient'|'manager_check_equipment'|'coordinate_prep_capacity'|'confirm_order_details'|'manager_followup';
export type FoodKitchenDelayReviewInput={commandId:string;ticketRevision:number;delayId:string;nextAction:FoodKitchenDelayNextAction};
export type FoodKitchenDelayReviewBatchEntry={drawerId:string;orderId:string;input:FoodKitchenDelayReviewInput};
export type FoodKitchenDelayReviewBatch={batchId:string;actorId:string;stationId:string;lane:FoodRegisterPrepLane;entries:FoodKitchenDelayReviewBatchEntry[];receipts:FoodKitchenDelayReviewReceipt[]};
export type FoodKitchenDelayReviewReceipt={actorId:string;stationId:string;drawerId:string;orderId:string;lane:FoodRegisterPrepLane;input:FoodKitchenDelayReviewInput;recordedAt:string};
export type FoodKitchenDelay={id:string;action:'report'|'clear';reason:FoodKitchenDelayReason|null;recordedAt:string;review?:{nextAction:FoodKitchenDelayNextAction;recordedAt:string}};
export type FoodKitchenDelayReceipt={commandId:string;actorId:string;stationId:string;drawerId:string;orderId:string;lane:FoodRegisterPrepLane;ticketRevision:number;sequence:number;input:FoodKitchenDelayInput;recordedAt:string};
export type FoodKitchenTicket = FoodKitchenCursor & {queuedAt:string;readyAt:string|null;revision:number;expedited?:true;delay?:FoodKitchenDelay;pickupWindow?:FoodKitchenPickupWindow;lines:{
  name:string;variantName:string;quantity:number;allergyNotes:string;modifiers:string[];
}[]};
const kitchenPath=(station:string,lane:FoodRegisterPrepLane)=>'/stations/'+encodeURIComponent(station)+'/kitchen/'+lane;
const registerParams = (after?: string) => after ? '?after=' + encodeURIComponent(after) : '';
function foodRegisterFetch<T>(tenant: string, path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  if (getActiveTenantId() !== tenant) return Promise.reject(new Error('Organization changed. Reopen the register.'));
  return apiFetch('/modules/food-truck-ops/register' + path, {
    method, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store',
    headers: { 'X-Tenant-Id': tenant }, signal,
  }).then(value => {
    if (getActiveTenantId() !== tenant) throw new Error('Organization changed. Reopen the register.');
    return value as T;
  });
}
export type FoodCateringInquiryInput={reference:string;serviceAt:string;headcount:number};
export type FoodCateringInquiry=FoodCateringInquiryInput & {id:string;createdAt:string};
export type FoodCateringLine={item:string;lane:'hot'|'cold'|'pack';quantity:number;unitCents:number};
export type FoodCateringApproval={requestId:string;prepDueAt:string;managerApproved:true;lines:FoodCateringLine[]};
export type FoodCateringDepositInput={expectedRevision:number;expectedSubtotalCents:number;depositTargetCents:number;dueAt:string;reference:string;reviewOnly:true};
export type FoodCateringDepositRevision={quoteId:string;quoteSubtotalCents:number;depositTargetCents:number;postTargetSubtotalCents:number;dueAt:string;reference:string;revision:number;recordedAt:string};
export type FoodCateringDepositPlan={quoteId:string;quoteSubtotalCents:number;serviceAt:string;asOf:string;
  status:'not_reviewed'|'target_passed'|'planning_only';plan:FoodCateringDepositRevision|null;priorRevisions:FoodCateringDepositRevision[];
  recordedReceivedCents:null;actualOutstandingCents:null};
export type FoodCateringWitnessInput={expectedSubtotalCents:number;expectedApprovedAt:string;expectedActorId:string;reference:string;method:'in_person'|'phone';witnessedExactQuote:true};
export type FoodCateringWitnessReceipt={quoteId:string;commandId:string;quoteSubtotalCents:number;quoteApprovedAt:string;witnessActorId:string|null;reference:string;method:FoodCateringWitnessInput['method'];recordedAt:string;witnessedOnly:true};
export type FoodCateringWitnessState={quoteId:string;quoteSubtotalCents:number;quoteApprovedAt:string;currentWitnessActorId:string;state:'witnessed'|'service_passed'|'awaiting_witness';receipt:FoodCateringWitnessReceipt|null;recordedReceivedCents:null;actualOutstandingCents:null};
export type FoodCateringClosureInput={reference:string;serviceAt:string;headcount:number;reason:'customer_withdrew'|'capacity_unavailable'|'outside_service_area'|'duplicate_inquiry'|'not_proceeding';confirmed:true};
export type FoodCateringClosure=Omit<FoodCateringClosureInput,'reason'>&{reason:FoodCateringClosureInput['reason']|'inquiry_revised';id:string;inquiryId:string;actorId:string;recordedAt:string;replacementId?:string};
export type FoodCateringRevisionInput={original:Pick<FoodCateringInquiry,'reference'|'serviceAt'|'headcount'>;replacement:Pick<FoodCateringInquiry,'reference'|'serviceAt'|'headcount'>;replacementId:string;confirmed:true};
export type FoodCateringWithdrawalInput={expectedSubtotalCents:number;expectedApprovedAt:string;reason:'customer_withdrew'|'service_changed'|'capacity_unavailable'|'quote_not_proceeding';confirmedNoCommitment:true};
export type FoodCateringWithdrawal=FoodCateringWithdrawalInput&{inquiryId:string;quoteId:string;actorId:string;commandId:string;recordedAt:string};
export type FoodCateringDepositReceiptInput={expectedActorId:string;basis:string;reference:string;observedCents:number;observedAt:string;
  method:'external_bank'|'external_processor'|'external_cash_receipt';witnessedExternalReceipt:true};
export type FoodCateringDepositReceipt=Omit<FoodCateringDepositReceiptInput,'expectedActorId'|'witnessedExternalReceipt'>&{
  id:string;inquiryId:string;quoteId:string;actorId:string;acceptanceId:string;planRevision:number;planTargetCents:number;quoteSubtotalCents:number;recordedAt:string};
export type FoodCateringDepositReceipts={inquiryId:string;quoteId:string;actorId:string;acceptanceId:string;basis:string;quoteSubtotalCents:number;planRevision:number;
  planTargetCents:number;acceptedAt:string;asOf:string;observedCents:number;unobservedTargetCents:number;subtotalLessObservedCents:number;
  actualOutstandingCents:null;canRecord:boolean;entries:FoodCateringDepositReceipt[]};
export type FoodCateringCase={currentManagerId?:string;closure?:FoodCateringClosure;withdrawal?:FoodCateringWithdrawal;costPlanAvailable?:true;depositPlanAvailable?:true;witnessedAcceptanceAvailable?:true;inquiry:FoodCateringInquiry;quote:(FoodCateringApproval & {approvedAt:string;subtotalCents:number;approvedBy?:string|null})|null;
  prepBrief:{reference:string;headcount:number;serviceAt:string;dueAt:string;lines:Omit<FoodCateringLine,'unitCents'>[]}|null};
export type FoodCateringPrepState='ready'|'needs_review'|'shortage';
export type FoodCateringDispatchInput={stationId:string;reference:string;physicallyChecked:true;lines:{lineNo:number;basis:string;dispatchedUnits:number;reason:string}[]};
type FoodCateringDispatchEvidence={lineNo:number;item:string;lane:'hot'|'cold'|'pack';plannedUnits:number;receivedUnits:number;originalShortfall:number;reviewRevision:number;
  handoffCommandId:string;handoffActorId:string;handoffReference:string;handoffRecordedAt:string;basis:string};
export type FoodCateringDispatchReceipt={id:string;inquiryId:string;quoteId:string;stationId:string;actorId:string;reference:string;recordedAt:string;
  lines:(FoodCateringDispatchEvidence&{dispatchedUnits:number;undispatchedUnits:number;reason:string})[]};
export type FoodCateringCloseoutLine={lineNo:number;item:string;plannedUnits:number;preparedUnits:number;shortfall:number;dispatchedUnits:number;retainedUnits:number;reviewRevision:number;dispatchId:string|null};
export type FoodCateringCloseoutReceipt={id:string;inquiryId:string;quoteId:string;actorId:string;basis:string;recordedAt:string;lines:FoodCateringCloseoutLine[]};
export type FoodCateringCloseoutDesk={inquiryId:string;quoteId:string;eligible:boolean;basis:string;lines:FoodCateringCloseoutLine[];blocked:number[];recorded:FoodCateringCloseoutReceipt|null};
export type FoodCateringDispatchDesk={inquiryId:string;quoteId:string;matchCode:string;history:FoodCateringDispatchReceipt[];
  lines:(FoodCateringDispatchEvidence&{stationId:string;stationLabel:string;canDispatch:boolean;status:'recorded'|'readiness-changed'|'different-manager-required'|'eligible'})[]};
export type FoodCateringHandoffInput={stationId:string;reviewRevision:number;readyUnits:number;shortfall:number;reference:string;internalOnly:true};
export type FoodCateringHandoffBatchInput={stationId:string;reference:string;internalOnly:true;lines:(Pick<FoodCateringHandoffInput,'reviewRevision'|'readyUnits'|'shortfall'>&{lineNo:number})[]};
export type FoodCateringHandoffBatchReceipt={inquiryId:string;quoteId:string;batchId:string;lines:FoodCateringHandoff[]};
export type FoodCateringHandoff=Omit<FoodCateringHandoffInput,'internalOnly'>&{lineNo:number;stationLabel:string;recordedAt:string};
export type FoodCateringCostInput={expectedRevision:number;plannedQty:number;laborCents:number|null;materialCents:number|null;sourceRef:string;sourceDate:string;estimateOnly:true};
export type FoodCateringCostPlan={lines:{lineNo:number;item:string;quantity:number;estimate:(Omit<FoodCateringCostInput,'estimateOnly'|'expectedRevision'> & {revision:number;lineNo:number;recordedAt:string})|null}[];
  totals:{laborCents:number;materialCents:number}|null};
export type FoodCateringPrepBatchLine={lineNo:number;revision:number;planned:number;ready:number};
export type FoodCateringPrepBatchReceipt={inquiryId:string;quoteId:string;batchId:string;lines:(FoodCateringPrepBatchLine&
  {state:'ready'|'shortage';shortfall:number|null;reviewedAt:string})[]};
export type FoodCateringPrepAction={state:'ready'|'needs_review';revision:number}|{state:'shortage';revision:number;shortfall:number};
export type FoodCateringPrepReview={state:FoodCateringPrepState;revision:number;shortfall:number|null;reviewedAt:string};
export type FoodCateringReadiness={matchCode?:string;serviceAt:string;dueAt:string;headcount:number;internalHandoffEnabled?:true;internalCloseout?:true;
  lines:(Omit<FoodCateringLine,'unitCents'>&{lineNo:number;review:FoodCateringPrepReview|null})[]};
export type FoodCateringLaneSheet={lane:FoodCateringLine['lane'];matchCode:string;dueAt:string;serviceAt:string;
  lines:{lineNo:number;quantity:number;state:FoodCateringPrepState;shortfall:number|null}[]};
const cateringReadinessPath=(id:string,quote:string)=>'/catering/'+encodeURIComponent(id)+'/quotes/'+encodeURIComponent(quote)+'/prep-readiness';
const cateringPath=(id:string)=>'/catering/'+encodeURIComponent(id);
export type FoodPickupCapacitySlot={start:string;end:string;limit:number};
export type FoodPickupCapacityReview={stopVersion:number;date:string;timezone:string;baseRevision:number;paused:boolean;reviewed:true;slots:FoodPickupCapacitySlot[]};
export type FoodPickupCapacity={stockPlanningAvailable?:true;status:'closed'|'unplanned'|'stale'|'paused'|'reviewed';revision:number;
  stop:{date:string;startTime:string;version:number;status:string};
  plan:{revision:number;stopVersion:number;date:string;timezone:string;paused:boolean;slots:FoodPickupCapacitySlot[];reviewedAt:string}|null};
export type FoodPickupMenuReview={status:'plan_unavailable'|'awaiting_review'|'ambiguous_time'|'ended'|'review_window_closed'|'schedule_changed'|'no_single_menu'|'overlapping_review'|'reviewed'|'candidate';
  planRevision:number;menu:{id:string;effectiveAt:string;items:{name:string;variants:string[]}[]}|null;
  windowStart?:string;windowEnd?:string;reviewedAt?:string|null;nativePosStockLimitsAvailable?:boolean};
export type FoodNativePosCapBatchInput=Omit<FoodNativePosCapInput,'itemId'|'quantity'|'expectedActorId'>&{items:{itemId:string;quantity:number}[]};
export type FoodNativePosCapBatchReceipt={batchId:string;stopId:string;stationId:string;recordedAt:string;caps:FoodNativePosCap[]};
export type FoodNativePosAdjustmentBatchInput={confirmed:true;reason:string;items:(Pick<FoodNativePosAdjustmentInput,'basis'|'direction'|'units'>&{capId:string})[]};
export type FoodNativePosAdjustmentBatchReceipt={batchId:string;stopId:string;stationId:string;recordedAt:string;adjustments:FoodNativePosAdjustment[]};
export type FoodNativePosCapInput={menuId:string;planRevision:number;itemId:string;quantity:number;windowStart:string;windowEnd:string;confirmNativeEnforcement:true;expectedActorId?:string};
export type FoodNativePosCap=Omit<FoodNativePosCapInput,'confirmNativeEnforcement'|'expectedActorId'>&{id:string;stopId:string;stationId:string};
export type FoodNativePosAdjustmentInput={basis:string;direction:'add'|'remove';units:number;reason:string;confirmed:true};
export type FoodNativePosAdjustment=Omit<FoodNativePosAdjustmentInput,'confirmed'>&{id:string;capId:string;stationId:string;stopId:string;menuId:string;itemId:string;revision:number;previousId:string|null;before:number;after:number;used:number;actorId:string;recordedAt:string};
export type FoodNativePosReconciliation={cap:FoodNativePosCap;basis:string;effective:number;used:number;remaining:number;events:FoodNativePosAdjustment[];adjustmentEnabled:boolean};
export type FoodNativePosCapDesk={menuId:string;planRevision:number;windowStart:string;windowEnd:string;stopId:string;stationId:string;actorId:string;activationEnabled:boolean;items:{id:string;name:string}[];caps:FoodNativePosCap[]};
export type FoodPickupAllocationAction={revision:number;orderVersion:number;expectedActorId?:string}&
  ({action:'allocate';planRevision:number;slotStart:string}|{action:'release'});
export type FoodPickupAllocation={revision:number;planRevision:number;action:'allocate'|'release';localStart:string;
  slotStart:string;slotEnd:string;recordedAt:string};
export type FoodPickupCancellationInput={orderVersion:number;revision:number;reason:string;reviewed:true};
export type FoodPickupCancellationReceipt={commandId:string;stationId:string;stopId:string;drawerId:string;orderId:string;actorId:string;input:FoodPickupCancellationInput;allocation:FoodPickupAllocation;voidReceipt:{orderId:string;version:number;voidedAt:string;actorId:string;reason:string}};
export type FoodPickupPreorderInput={order:FoodRegisterOrderInput;planRevision:number;slotStart:string;reviewed:true};
export type FoodPickupPreorderReceipt={commandId:string;stationId:string;drawerId:string;stopId:string;actorId:string;orderId:string;input:FoodPickupPreorderInput;allocation:FoodPickupAllocation};
export type FoodPickupAllocationBatchEntry={drawerId:string;orderId:string;operationId:string;input:FoodPickupAllocationAction};
export type FoodPickupAllocationBatchReceipt={id:string;stopId:string;stationId:string;actorId:string;entries:FoodPickupAllocationBatchEntry[];
  results:{drawerId:string;orderId:string;operationId:string;value:FoodPickupAllocation}[]};
export type FoodPickupWindowOccupancy=FoodPickupCapacitySlot&{windowStart:string;windowEnd:string;used:number;remaining:number;future:boolean};
export type FoodPickupAllocationDesk={planRevision:number;canAllocate:boolean;choices:FoodPickupCapacitySlot[];occupancy?:FoodPickupWindowOccupancy[]|null;truncated:boolean;
  tickets:{drawerId:string;orderId:string;version:number;availableForMenu:boolean;assignedElsewhere:boolean;stockClaimPending?:boolean;canCancel?:boolean;
    allocation:FoodPickupAllocation|null;revision:number}[]};
const pickupCapacityPath=(stop:string,station:string)=>'/stops/'+encodeURIComponent(stop)+'/stations/'+encodeURIComponent(station)+'/pickup-plan';
const stockPath=(station:string)=>'/stations/'+encodeURIComponent(station)+'/stock';
const stockCost=(station:string,drawer:string,receipt:string)=>stockPath(station)+'/drawers/'+encodeURIComponent(drawer)+
  '/receipts/'+encodeURIComponent(receipt)+'/cost-evidence';
const stockIngredients=(station:string)=>stockPath(station)+'/ingredients';
const stockIngredient=(station:string,ingredient:string)=>stockIngredients(station)+'/'+encodeURIComponent(ingredient);
const stockRecipes=(station:string,menu:string)=>stockPath(station)+'/menus/'+encodeURIComponent(menu)+'/recipes';
const registerDrawer = (id: string) => '/drawers/' + encodeURIComponent(id);
const registerOrder = (drawer: string,order: string) => registerDrawer(drawer) + '/orders/' + encodeURIComponent(order);
export const foodRegisterApi = {
  kitchenLanes:(tenant:string,after?:string,signal?:AbortSignal)=>
    foodRegisterFetch<{lanes:FoodKitchenLane[];nextCursor:string|null}>(tenant,'/stations/kitchen'+registerParams(after),'GET',undefined,signal),
  exactStationKitchenLanes:(tenant:string,station:string,signal?:AbortSignal)=>foodRegisterFetch<{lanes:FoodKitchenLane[];nextCursor:string|null}>(tenant,'/stations/kitchen?station='+encodeURIComponent(station),'GET',undefined,signal),
  nativeAvailability:(tenant:string,station:string,signal?:AbortSignal)=>foodRegisterFetch<FoodRegisterNativeAvailability>(tenant,
    '/stations/'+encodeURIComponent(station)+'/native-availability','GET',undefined,signal),
  kitchenDelayBatchActor:(tenant:string,station:string,lane:FoodRegisterPrepLane)=>foodRegisterFetch<{actorId:string;stationId:string;lane:FoodRegisterPrepLane}>(tenant,kitchenPath(station,lane)+'/delay-review-batch'),
  reviewKitchenDelayBatch:(tenant:string,station:string,lane:FoodRegisterPrepLane,batchId:string,expectedActorId:string,entries:FoodKitchenDelayReviewBatchEntry[])=>foodRegisterFetch<FoodKitchenDelayReviewBatch>(tenant,kitchenPath(station,lane)+'/delay-review-batch','PUT',{batchId,expectedActorId,entries}),
  reviewKitchenDelay:(tenant:string,station:string,lane:FoodRegisterPrepLane,ticket:FoodKitchenCursor,command:FoodKitchenDelayReviewInput)=>foodRegisterFetch<FoodKitchenDelayReviewReceipt>(tenant,kitchenPath(station,lane)+'/tickets/'+encodeURIComponent(ticket.drawerId)+'/'+encodeURIComponent(ticket.orderId)+'/delay-review','PUT',command),
  changeKitchenDelay:(tenant:string,station:string,lane:FoodRegisterPrepLane,ticket:FoodKitchenCursor,command:FoodKitchenDelayInput)=>
    foodRegisterFetch<FoodKitchenDelayReceipt>(tenant,kitchenPath(station,lane)+'/tickets/'+encodeURIComponent(ticket.drawerId)+'/'+encodeURIComponent(ticket.orderId)+'/delay','PUT',command),
  kitchenExpedite:(tenant:string,station:string,lane:FoodRegisterPrepLane,ticket:FoodKitchenCursor)=>
    foodRegisterFetch<FoodKitchenExpedite>(tenant,kitchenPath(station,lane)+'/tickets/'+encodeURIComponent(ticket.drawerId)+'/'+encodeURIComponent(ticket.orderId)+'/expedite'),
  changeKitchenExpedite:(tenant:string,station:string,lane:FoodRegisterPrepLane,ticket:FoodKitchenCursor,command:FoodKitchenExpediteInput)=>
    foodRegisterFetch<FoodKitchenExpediteEvent>(tenant,kitchenPath(station,lane)+'/tickets/'+encodeURIComponent(ticket.drawerId)+'/'+encodeURIComponent(ticket.orderId)+'/expedite','PUT',command),
  packingDesk:(tenant:string,station:string,drawer:string,receipt:string)=>foodRegisterFetch<FoodPackingDesk>(tenant,'/stations/'+encodeURIComponent(station)+'/drawers/'+encodeURIComponent(drawer)+'/receipts/'+encodeURIComponent(receipt)+'/packing'),
  recordPacking:(tenant:string,station:string,drawer:string,receipt:string,command:string,input:FoodPackingInput)=>foodRegisterFetch<FoodPackingReceipt>(tenant,'/stations/'+encodeURIComponent(station)+'/drawers/'+encodeURIComponent(drawer)+'/receipts/'+encodeURIComponent(receipt)+'/packing/'+encodeURIComponent(command),'PUT',input),
  kitchenExpo:(tenant:string,station:string,after?:string,signal?:AbortSignal)=>foodRegisterFetch<{stationId:string;currentActorId:string;orders:FoodExpoOrder[];nextCursor:string|null}>(tenant,
    '/stations/'+encodeURIComponent(station)+'/expo'+registerParams(after),'GET',undefined,signal),
  assembleExpo:(tenant:string,station:string,drawer:string,order:string,commandId:string,basis:string)=>
    foodRegisterFetch<FoodExpoAssembly>(tenant,'/stations/'+encodeURIComponent(station)+'/expo/'+encodeURIComponent(drawer)+'/'+encodeURIComponent(order)+'/'+encodeURIComponent(commandId),
      'PUT',{basis,observed:true}),
  cashierWalkUpDesk:(tenant:string,station:string,drawer:string,receipt:string)=>foodRegisterFetch<FoodCashierWalkUpDesk>(tenant,'/stations/'+encodeURIComponent(station)+'/drawers/'+encodeURIComponent(drawer)+'/receipts/'+encodeURIComponent(receipt)+'/walk-up-handoff'),
  cashierWalkUpReceipt:(tenant:string,station:string,drawer:string,receipt:string,id:string)=>foodRegisterFetch<FoodExpoWalkUpHandoff>(tenant,'/stations/'+encodeURIComponent(station)+'/drawers/'+encodeURIComponent(drawer)+'/receipts/'+encodeURIComponent(receipt)+'/walk-up-handoff/'+encodeURIComponent(id)),
  recordCashierWalkUp:(tenant:string,station:string,drawer:string,receipt:string,id:string,input:FoodExpoWalkUpInput)=>foodRegisterFetch<FoodExpoWalkUpHandoff>(tenant,'/stations/'+encodeURIComponent(station)+'/drawers/'+encodeURIComponent(drawer)+'/receipts/'+encodeURIComponent(receipt)+'/walk-up-handoff/'+encodeURIComponent(id),'PUT',input),
  expoWalkUpHandoff:(tenant:string,station:string,drawer:string,order:string,command:string,signal?:AbortSignal)=>
    foodRegisterFetch<FoodExpoWalkUpHandoff>(tenant,'/stations/'+encodeURIComponent(station)+'/expo/'+encodeURIComponent(drawer)+'/'+encodeURIComponent(order)+'/'+encodeURIComponent(command)+'/walk-up-handoff','GET',undefined,signal),
  recordExpoWalkUpHandoff:(tenant:string,station:string,drawer:string,order:string,command:string,input:FoodExpoWalkUpInput)=>
    foodRegisterFetch<FoodExpoWalkUpHandoff>(tenant,'/stations/'+encodeURIComponent(station)+'/expo/'+encodeURIComponent(drawer)+'/'+encodeURIComponent(order)+'/'+encodeURIComponent(command)+'/walk-up-handoff','PUT',input),
  assembleExpoBatch:(tenant:string,station:string,commandId:string,entries:FoodExpoBatchEntry[])=>
    foodRegisterFetch<{id:string;stationId:string;actorId:string;entries:FoodExpoBatchEntry[];assemblies:FoodExpoAssembly[]}>(tenant,
      '/stations/'+encodeURIComponent(station)+'/expo/batches/'+encodeURIComponent(commandId),'PUT',{entries}),
  kitchenQueue:(tenant:string,station:string,lane:FoodRegisterPrepLane,state:FoodKitchenState,after:FoodKitchenCursor|null,signal?:AbortSignal,ticketSuffix?:string)=>
    foodRegisterFetch<{tickets:FoodKitchenTicket[];next:FoodKitchenCursor|null}>(tenant,kitchenPath(station,lane)+
      '?'+new URLSearchParams({state,...after,...(ticketSuffix?{ticketSuffix}:{})}),'GET',undefined,signal),
  kitchenActionReceipt:(tenant:string,station:string,lane:FoodRegisterPrepLane,ticket:FoodKitchenCursor,command:FoodKitchenCommand)=>
    foodRegisterFetch<FoodKitchenReceiptState>(tenant,kitchenPath(station,lane)+'/tickets/'+
      encodeURIComponent(ticket.drawerId)+'/'+encodeURIComponent(ticket.orderId)+'/action-receipt?'+new URLSearchParams({
        action:command.action,revision:String(command.revision),commandId:command.commandId,
        ...(command.expectedActorId?{expectedActorId:command.expectedActorId}:{})
      }).toString()),
  kitchenReadyBatch:(tenant:string,station:string,lane:FoodRegisterPrepLane,id:string,input:import('../components/industry/food-kitchen-ready-batch').KitchenReadyBatchInput)=>
    foodRegisterFetch<import('../components/industry/food-kitchen-ready-batch').KitchenReadyBatchReceipt>(tenant,kitchenPath(station,lane)+'/ready-batches/'+encodeURIComponent(id),'PUT',input),
  actOnKitchenTicket:(tenant:string,station:string,lane:FoodRegisterPrepLane,ticket:FoodKitchenCursor,command:FoodKitchenCommand)=>
    foodRegisterFetch<FoodKitchenActionReceipt>(tenant,kitchenPath(station,lane)+'/tickets/'+
      encodeURIComponent(ticket.drawerId)+'/'+encodeURIComponent(ticket.orderId)+'/action','PUT',command),
  kitchenStaffSwapReview:(tenant:string,station:string)=>foodRegisterFetch<FoodKitchenStaffSwapReview>(tenant,'/stations/'+encodeURIComponent(station)+'/kitchen-staff-swap'),
  swapKitchenStaff:(tenant:string,station:string,command:string,input:FoodKitchenStaffSwapInput)=>foodRegisterFetch<FoodKitchenStaffSwapReceipt>(tenant,'/stations/'+encodeURIComponent(station)+'/kitchen-staff-swap/'+encodeURIComponent(command),'PUT',input),
  kitchenAssignment:(tenant:string,station:string,lane:FoodRegisterPrepLane,signal?:AbortSignal)=>
    foodRegisterFetch<FoodKitchenAssignment>(tenant,kitchenPath(station,lane)+'/assignment','GET',undefined,signal),
  assignKitchen:(tenant:string,station:string,lane:FoodRegisterPrepLane,command:FoodKitchenAssignment & {commandId:string})=>
    foodRegisterFetch<FoodKitchenAssignment>(tenant,kitchenPath(station,lane)+'/assignment','PUT',command),

  reorderDesk:(tenant:string,station:string,ingredient:string)=>
    foodRegisterFetch<FoodReorderDesk>(tenant,stockIngredient(station,ingredient)+'/reorder-worksheets'),
  reorderDeliveryBatchDesk:(tenant:string,station:string,after?:string)=>
    foodRegisterFetch<FoodReorderDeliveryBatchDesk>(tenant,stockPath(station)+'/reorder-delivery-batches'+registerParams(after)),
  receiveReorderDeliveryBatch:(tenant:string,station:string,id:string,input:FoodReorderDeliveryBatchInput)=>
    foodRegisterFetch<FoodReorderDeliveryBatchReceipt>(tenant,stockPath(station)+'/reorder-delivery-batches/'+encodeURIComponent(id),'PUT',input),
  reorderDeliveries:(tenant:string,station:string,ingredient:string,worksheet:string)=>
    foodRegisterFetch<FoodReorderDeliveryDesk>(tenant,stockIngredient(station,ingredient)+'/reorder-worksheets/'+encodeURIComponent(worksheet)+'/deliveries'),
  receiveReorderDelivery:(tenant:string,station:string,ingredient:string,worksheet:string,id:string,input:FoodReorderDeliveryInput)=>
    foodRegisterFetch<FoodReorderDelivery>(tenant,stockIngredient(station,ingredient)+'/reorder-worksheets/'+encodeURIComponent(worksheet)+'/deliveries/'+encodeURIComponent(id),'PUT',input),
  cancelReorderRemainder:(tenant:string,station:string,ingredient:string,worksheet:string,id:string,input:FoodReorderDeliveryCancellationInput)=>
    foodRegisterFetch<FoodReorderDeliveryCancellation>(tenant,stockIngredient(station,ingredient)+'/reorder-worksheets/'+encodeURIComponent(worksheet)+'/delivery-cancellations/'+encodeURIComponent(id),'PUT',input),
  draftReorder:(tenant:string,station:string,ingredient:string,id:string,draft:FoodReorderDraft)=>
    foodRegisterFetch<FoodReorderWorksheet>(tenant,stockIngredient(station,ingredient)+'/reorder-worksheets/'+encodeURIComponent(id),'PUT',draft),
  reviewReorder:(tenant:string,station:string,ingredient:string,id:string,reviewId:string,input:{reason:string;reviewed:true})=>
    foodRegisterFetch<FoodReorderWorksheet>(tenant,stockIngredient(station,ingredient)+'/reorder-worksheets/'+encodeURIComponent(id)+
      '/reviews/'+encodeURIComponent(reviewId),'PUT',input),
  recordStockCountBatch:(tenant:string,station:string,id:string,input:FoodStockCountBatchInput)=>
    foodRegisterFetch<FoodStockCountBatchReceipt>(tenant,stockPath(station)+'/count-batches/'+encodeURIComponent(id),'PUT',input),
  recordStockWasteBatch:(tenant:string,station:string,id:string,input:FoodStockWasteBatchInput)=>
    foodRegisterFetch<FoodStockWasteBatchReceipt>(tenant,stockPath(station)+'/waste-batches/'+encodeURIComponent(id),'PUT',input),
  stockWasteReview:(tenant:string,station:string)=>
    foodRegisterFetch<FoodWasteReview>(tenant,stockPath(station)+'/waste-review'),
  paidWasteReview:(tenant:string,station:string,drawer:string,receipt:string)=>
    foodRegisterFetch<FoodPaidWasteReview>(tenant,'/stations/'+encodeURIComponent(station)+'/stock/drawers/'+encodeURIComponent(drawer)+'/receipts/'+encodeURIComponent(receipt)+'/extra-waste'),
  recordPaidWaste:(tenant:string,station:string,drawer:string,receipt:string,commandId:string,input:FoodPaidWasteInput)=>
    foodRegisterFetch<FoodPaidWasteSaved>(tenant,'/stations/'+encodeURIComponent(station)+'/stock/drawers/'+encodeURIComponent(drawer)+'/receipts/'+encodeURIComponent(receipt)+'/extra-waste/'+encodeURIComponent(commandId),'PUT',input),
  receiptConfigurationCost:(tenant:string,station:string,drawer:string,receipt:string)=>foodRegisterFetch<FoodReceiptConfigurationCost>(tenant,stockCost(station,drawer,receipt)+'/configurations'),
  receiptCostEstimate:(tenant:string,station:string,drawer:string,receipt:string)=>
    foodRegisterFetch<FoodPurchaseCostEstimate>(tenant,stockCost(station,drawer,receipt)),
  recordReceiptCostBatch:(tenant:string,station:string,drawer:string,receipt:string,id:string,input:FoodReceiptCostBatchInput)=>
    foodRegisterFetch<FoodReceiptCostBatchReceipt>(tenant,stockCost(station,drawer,receipt)+'-batches/'+encodeURIComponent(id),'PUT',input),
  recordReceiptCost:(tenant:string,station:string,drawer:string,receipt:string,id:string,evidence:FoodPurchaseCostEvidence)=>
    foodRegisterFetch<FoodPurchaseCostEvidence>(tenant,stockCost(station,drawer,receipt)+'/'+encodeURIComponent(id),'PUT',evidence),
  cateringCloseout:(tenant:string,id:string,quote:string)=>foodRegisterFetch<FoodCateringCloseoutDesk>(tenant,cateringReadinessPath(id,quote).replace(/prep-readiness$/,'internal-closeout')),
  recordCateringCloseout:(tenant:string,id:string,quote:string,command:string,input:{basis:string;confirmedInternalOnly:true})=>foodRegisterFetch<FoodCateringCloseoutReceipt>(tenant,cateringReadinessPath(id,quote).replace(/prep-readiness$/,'internal-closeout')+'/'+encodeURIComponent(command),'PUT',input),
  cateringDispatch:(tenant:string,id:string,quote:string)=>
    foodRegisterFetch<FoodCateringDispatchDesk>(tenant,cateringReadinessPath(id,quote).replace(/prep-readiness$/,'internal-dispatch')),
  recordCateringDispatch:(tenant:string,id:string,quote:string,command:string,input:FoodCateringDispatchInput)=>
    foodRegisterFetch<FoodCateringDispatchReceipt>(tenant,cateringReadinessPath(id,quote).replace(/prep-readiness$/,'internal-dispatch')+'/'+encodeURIComponent(command),'PUT',input),
  cateringPrepHandoffs:(tenant:string,id:string,quote:string)=>foodRegisterFetch<{handoffs:FoodCateringHandoff[];eligible:number[]}>(tenant,
    cateringReadinessPath(id,quote).replace(/prep-readiness$/,'prep-handoffs')),
  recordCateringHandoffBatch:(tenant:string,id:string,quote:string,key:string,input:FoodCateringHandoffBatchInput)=>
    foodRegisterFetch<FoodCateringHandoffBatchReceipt>(tenant,cateringReadinessPath(id,quote).replace(/prep-readiness$/,'prep-handoffs')+'/batch/'+encodeURIComponent(key),'PUT',input),
  recordCateringPrepHandoff:(tenant:string,id:string,quote:string,line:number,key:string,input:FoodCateringHandoffInput)=>
    foodRegisterFetch<FoodCateringHandoff>(tenant,cateringReadinessPath(id,quote).replace(/prep-readiness$/,'prep-handoffs')+'/'+line+'/'+encodeURIComponent(key),'PUT',input),
  cateringCostPlan:(tenant:string,id:string,quote:string)=>foodRegisterFetch<FoodCateringCostPlan>(tenant,
    cateringReadinessPath(id,quote).replace(/prep-readiness$/,'estimated-costs')),
  recordCateringCostPlan:(tenant:string,id:string,quote:string,line:number,key:string,input:FoodCateringCostInput)=>
    foodRegisterFetch<NonNullable<FoodCateringCostPlan['lines'][number]['estimate']>>(tenant,
      cateringReadinessPath(id,quote).replace(/prep-readiness$/,'estimated-costs')+'/'+line+'/'+encodeURIComponent(key),'PUT',input),
  cateringReadiness:(tenant:string,id:string,quote:string)=>foodRegisterFetch<FoodCateringReadiness>(tenant,cateringReadinessPath(id,quote)),
  cateringLaneSheet:(tenant:string,id:string,quote:string,lane:FoodCateringLine['lane'],signal?:AbortSignal)=>
    foodRegisterFetch<FoodCateringLaneSheet>(tenant,cateringReadinessPath(id,quote)+'/lane-sheet/'+lane,'GET',undefined,signal),
  recordCateringPrepBatch:(tenant:string,inquiry:string,quote:string,batchId:string,lines:FoodCateringPrepBatchLine[])=>
    foodRegisterFetch<FoodCateringPrepBatchReceipt>(tenant,cateringReadinessPath(inquiry,quote)+'/measured-batch/'+encodeURIComponent(batchId),'PUT',{lines}),
  recordCateringReadiness:(tenant:string,id:string,quote:string,line:number,command:string,input:FoodCateringPrepAction)=>
    foodRegisterFetch<FoodCateringPrepReview>(tenant,cateringReadinessPath(id,quote)+'/'+line+'/'+encodeURIComponent(command),'PUT',input),
  cateringWitnessedAcceptance:(tenant:string,id:string,quote:string)=>foodRegisterFetch<FoodCateringWitnessState>(tenant,
    cateringReadinessPath(id,quote).replace(/prep-readiness$/,'witnessed-acceptance')),
  recordCateringWitnessedAcceptance:(tenant:string,id:string,quote:string,command:string,input:FoodCateringWitnessInput)=>
    foodRegisterFetch<FoodCateringWitnessReceipt>(tenant,cateringReadinessPath(id,quote).replace(/prep-readiness$/,'witnessed-acceptance')+'/'+encodeURIComponent(command),'PUT',input),
  cateringDepositReceipts:(tenant:string,id:string,quote:string)=>foodRegisterFetch<FoodCateringDepositReceipts>(tenant,cateringReadinessPath(id,quote).replace(/prep-readiness$/,'deposit-receipts')),
  recordCateringDepositReceipt:(tenant:string,id:string,quote:string,command:string,input:FoodCateringDepositReceiptInput)=>
    foodRegisterFetch<FoodCateringDepositReceipt>(tenant,cateringReadinessPath(id,quote).replace(/prep-readiness$/,'deposit-receipts')+'/'+encodeURIComponent(command),'PUT',input),
  cateringDepositPlan:(tenant:string,id:string,quote:string)=>foodRegisterFetch<FoodCateringDepositPlan>(tenant,
    cateringReadinessPath(id,quote).replace(/prep-readiness$/,'deposit-plan')),
  reviewCateringDepositPlan:(tenant:string,id:string,quote:string,command:string,input:FoodCateringDepositInput)=>
    foodRegisterFetch<FoodCateringDepositRevision>(tenant,cateringReadinessPath(id,quote).replace(/prep-readiness$/,'deposit-plan')+'/'+encodeURIComponent(command),'PUT',input),
  cateringInquiries:(tenant:string,after?:string)=>foodRegisterFetch<{entries:(FoodCateringInquiry&{approved:boolean;closed?:true;withdrawn?:true})[];nextCursor:string|null}>(tenant,'/catering'+registerParams(after)),
  cateringInquiry:(tenant:string,id:string,signal?:AbortSignal)=>foodRegisterFetch<FoodCateringCase>(tenant,cateringPath(id),'GET',undefined,signal),
  createCateringInquiry:(tenant:string,id:string,input:FoodCateringInquiryInput)=>foodRegisterFetch<FoodCateringInquiry>(tenant,cateringPath(id),'PUT',input),
  reviseCateringInquiry:(tenant:string,id:string,command:string,input:FoodCateringRevisionInput)=>foodRegisterFetch<{closure:FoodCateringClosure;replacement:FoodCateringInquiry}>(tenant,cateringPath(id)+'/revision/'+encodeURIComponent(command),'PUT',input),
  closeCateringInquiry:(tenant:string,id:string,command:string,input:FoodCateringClosureInput)=>foodRegisterFetch<FoodCateringClosure>(tenant,cateringPath(id)+'/disposition/'+encodeURIComponent(command),'PUT',input),
  withdrawCateringQuote:(tenant:string,inquiry:string,quote:string,command:string,input:FoodCateringWithdrawalInput)=>foodRegisterFetch<FoodCateringWithdrawal>(tenant,cateringPath(inquiry)+'/quotes/'+encodeURIComponent(quote)+'/withdraw/'+encodeURIComponent(command),'PUT',input),
  approveCateringQuote:(tenant:string,id:string,input:FoodCateringApproval&{expectedActorId?:string})=>foodRegisterFetch<NonNullable<FoodCateringCase['quote']>>(tenant,cateringPath(id)+'/approval','PUT',input),
  pickupAllocations:(tenant:string,stop:string,station:string)=>
    foodRegisterFetch<FoodPickupAllocationDesk>(tenant,pickupCapacityPath(stop,station)+'/allocations'),
  pickupAllocationCommand:(tenant:string,stop:string,station:string,drawer:string,ticket:string,command:string)=>
    foodRegisterFetch<{tenantId:string;stopId:string;stationId:string;drawerId:string;orderId:string;operationId:string;actorId:string;state:'recorded'|'not_recorded';input:FoodPickupAllocationAction|null;value:FoodPickupAllocation|null}>(tenant,pickupCapacityPath(stop,station)+'/allocations/'+encodeURIComponent(drawer)+'/'+encodeURIComponent(ticket)+'/'+encodeURIComponent(command)),
  recordPickupAllocation:(tenant:string,stop:string,station:string,drawer:string,ticket:string,command:string,input:FoodPickupAllocationAction)=>
    foodRegisterFetch<FoodPickupAllocation>(tenant,pickupCapacityPath(stop,station)+'/allocations/'+encodeURIComponent(drawer)+'/'+
      encodeURIComponent(ticket)+'/'+encodeURIComponent(command),'PUT',input),
  cancelReservedPickup:(tenant:string,stop:string,station:string,drawer:string,order:string,id:string,input:FoodPickupCancellationInput)=>
    foodRegisterFetch<FoodPickupCancellationReceipt>(tenant,pickupCapacityPath(stop,station)+'/cancel-reservation/'+encodeURIComponent(drawer)+'/'+encodeURIComponent(order)+'/'+encodeURIComponent(id),'PUT',input),
  createPickupPreorder:(tenant:string,stop:string,station:string,drawer:string,id:string,input:FoodPickupPreorderInput)=>
    foodRegisterFetch<FoodPickupPreorderReceipt>(tenant,pickupCapacityPath(stop,station)+'/preorders/'+encodeURIComponent(drawer)+'/'+encodeURIComponent(id),'PUT',input),
  recordPickupAllocationBatch:(tenant:string,stop:string,station:string,id:string,entries:FoodPickupAllocationBatchEntry[])=>
    foodRegisterFetch<FoodPickupAllocationBatchReceipt>(tenant,pickupCapacityPath(stop,station)+'/allocation-batches/'+encodeURIComponent(id),'PUT',{entries,reviewed:true}),
  pickupMenuPreview:(tenant:string,stop:string,station:string,signal?:AbortSignal)=>
    foodRegisterFetch<import('@/lib/food-pickup-menu-board').PickupMenuPreview>(tenant,pickupCapacityPath(stop,station)+'/menu-preview','GET',undefined,signal),
  pickupMenuBoard:(tenant:string,stop:string,station:string,signal?:AbortSignal)=>
    foodRegisterFetch<import('@/lib/food-pickup-menu-board').PickupMenuBoard>(tenant,pickupCapacityPath(stop,station)+'/menu-board','GET',undefined,signal),
  upcomingStopMenus:(tenant:string,station:string,from:string,to:string,signal?:AbortSignal)=>
    foodRegisterFetch<import('./food-upcoming-stop-menus').UpcomingStopMenus>(tenant,'/stations/'+encodeURIComponent(station)+
      '/upcoming-stop-menus?'+new URLSearchParams({from,to}),'GET',undefined,signal),
  reviewStopPickupMenu:(tenant:string,stop:string,station:string,signal?:AbortSignal)=>
    foodRegisterFetch<FoodPickupMenuReview>(tenant,pickupCapacityPath(stop,station)+'/menu-review','GET',undefined,signal),
  confirmStopPickupMenu:(tenant:string,stop:string,station:string,command:string,input:{planRevision:number;menuId:string;reviewed:true})=>
    foodRegisterFetch<{planRevision:number;menuId:string}>(tenant,pickupCapacityPath(stop,station)+'/menu-review/'+encodeURIComponent(command),'PUT',input),
  activateNativePosCapBatch:(tenant:string,stop:string,station:string,id:string,input:FoodNativePosCapBatchInput)=>
    foodRegisterFetch<FoodNativePosCapBatchReceipt>(tenant,pickupCapacityPath(stop,station)+'/native-stock-limits/batch/'+encodeURIComponent(id),'PUT',input),
  adjustNativePosCapBatch:(tenant:string,stop:string,station:string,id:string,input:FoodNativePosAdjustmentBatchInput)=>
    foodRegisterFetch<FoodNativePosAdjustmentBatchReceipt>(tenant,pickupCapacityPath(stop,station)+'/native-stock-limits/adjustment-batch/'+encodeURIComponent(id),'PUT',input),
  nativePosCaps:(tenant:string,stop:string,station:string,signal?:AbortSignal)=>foodRegisterFetch<FoodNativePosCapDesk>(tenant,pickupCapacityPath(stop,station)+'/native-stock-limits','GET',undefined,signal),
  nativePosCapReceipt:(tenant:string,stop:string,station:string,id:string)=>foodRegisterFetch<{actorId:string;cap:FoodNativePosCap}>(tenant,pickupCapacityPath(stop,station)+'/native-stock-limits/'+encodeURIComponent(id)+'/receipt'),
  nativePosReconciliation:(tenant:string,stop:string,station:string,capId:string)=>foodRegisterFetch<FoodNativePosReconciliation>(tenant,pickupCapacityPath(stop,station)+'/native-stock-limits/'+encodeURIComponent(capId)+'/reconciliation'),
  adjustNativePosCap:(tenant:string,stop:string,station:string,capId:string,id:string,input:FoodNativePosAdjustmentInput)=>foodRegisterFetch<FoodNativePosAdjustment>(tenant,pickupCapacityPath(stop,station)+'/native-stock-limits/'+encodeURIComponent(capId)+'/adjustments/'+encodeURIComponent(id),'PUT',input),
  activateNativePosCap:(tenant:string,stop:string,station:string,id:string,input:FoodNativePosCapInput)=>foodRegisterFetch<FoodNativePosCap>(tenant,pickupCapacityPath(stop,station)+'/native-stock-limits/'+encodeURIComponent(id),'PUT',input),
  stopStockReplan:(tenant:string,stop:string,station:string,cap:string,signal?:AbortSignal)=>
    foodRegisterFetch<import('./food-stock-stop-desk').StopStockReplan>(tenant,pickupCapacityPath(stop,station)+
      '/stock-plans/'+encodeURIComponent(cap)+'/replan-readiness','GET',undefined,signal),
  stopStockDesk:(tenant:string,stop:string,station:string,signal?:AbortSignal)=>
    foodRegisterFetch<import('./food-stock-stop-desk').StopStockDesk>(tenant,pickupCapacityPath(stop,station)+'/stock-desk','GET',undefined,signal),
  reviewStopStock:(tenant:string,stop:string,station:string,operation:string,input:import('./food-stock-stop-desk').StopStockReview)=>
    foodRegisterFetch<import('./food-stock-stop-desk').StopStockPlan>(tenant,
      pickupCapacityPath(stop,station)+'/stock-plans/'+encodeURIComponent(operation),'PUT',input),
  writeStopStock:(tenant:string,stop:string,station:string,drawer:string,order:string,operation:string,input:import('./food-stock-stop-desk').StopStockAction)=>
    foodRegisterFetch<import('./food-stock-stop-desk').StopStockReceipt>(tenant,pickupCapacityPath(stop,station)+'/stock-claims/'+encodeURIComponent(drawer)+'/'+
      encodeURIComponent(order)+'/'+encodeURIComponent(operation),'PUT',input),
  pickupCapacity:(tenant:string,stop:string,station:string)=>foodRegisterFetch<FoodPickupCapacity>(tenant,pickupCapacityPath(stop,station)),
  reviewPickupCapacity:(tenant:string,stop:string,station:string,id:string,input:FoodPickupCapacityReview)=>
    foodRegisterFetch<{revision:number}>(tenant,pickupCapacityPath(stop,station)+'/'+encodeURIComponent(id),'PUT',input),
  stockThresholdReview:(tenant:string,station:string,ingredient:string)=>foodRegisterFetch<{stationId:string;ingredient:FoodStockIngredient;thresholdRevision:number}>(tenant,'/stations/'+encodeURIComponent(station)+'/stock/ingredients/'+encodeURIComponent(ingredient)+'/threshold'),
  reviseStockThreshold:(tenant:string,station:string,ingredient:string,command:string,input:{expectedStockRevision:number;expectedThresholdRevision:number;expectedLowStockAt:number|null;lowStockAt:number|null;reason:string;reviewed:true})=>foodRegisterFetch<{stationId:string;ingredientId:string;actorId:string;commandId:string;thresholdRevision:number;input:{expectedStockRevision:number;expectedThresholdRevision:number;expectedLowStockAt:number|null;lowStockAt:number|null;reason:string;reviewed:true};recordedAt:string}>(tenant,'/stations/'+encodeURIComponent(station)+'/stock/ingredients/'+encodeURIComponent(ingredient)+'/threshold/'+encodeURIComponent(command),'PUT',input),
  stockIngredients:(tenant:string,station:string,after?:string)=>
    foodRegisterFetch<{ingredients:FoodStockIngredient[];nextCursor:string|null}>(tenant,stockIngredients(station)+registerParams(after)),
  saveStockIngredient:(tenant:string,station:string,id:string,command:FoodStockIngredientInput)=>
    foodRegisterFetch<FoodStockIngredient>(tenant,stockIngredient(station,id),'PUT',command),
  stopItemTrace:(tenant:string,stop:string)=>
    foodRegisterFetch<FoodStopItemTrace>(tenant,'/stop-ledgers/'+encodeURIComponent(stop)+'/item-trace'),
  stopItemReceiptDetail:(tenant:string,stop:string,key:FoodStopItemTraceKey,receipt:string)=>
    foodRegisterFetch<FoodStopItemReceiptDetail>(tenant,'/stop-ledgers/'+encodeURIComponent(stop)+'/item-trace/evidence/'+encodeURIComponent(receipt)+'?'+new URLSearchParams(key)),
  stopItemEvidence:(tenant:string,stop:string,key:FoodStopItemTraceKey)=>
    foodRegisterFetch<FoodStopItemEvidence>(tenant,'/stop-ledgers/'+encodeURIComponent(stop)+'/item-trace/evidence?'+
      new URLSearchParams(key).toString()),
  compareFoodStationPair:(tenant:string,filter:FoodStationPairInput,stops?:{left:string[];right:string[]})=>
    foodRegisterFetch<FoodStationPair>(tenant,'/station-pair-comparison?'+new URLSearchParams({
      ...filter,...(stops?{leftStops:stops.left.join(','),rightStops:stops.right.join(',')}:{})}).toString()),
  compareFoodStops:(tenant:string,filter:FoodStopComparisonFilter,stops?:string[])=>
    foodRegisterFetch<FoodStopComparison>(tenant,'/stop-comparison?'+new URLSearchParams({...filter,...(stops?{stops:stops.join(',')}:{})})),
  stopLedger:(tenant:string,stop:string)=>
    foodRegisterFetch<FoodStopLedgerReport>(tenant,'/stop-ledgers/'+encodeURIComponent(stop)),
  stopLedgerReviewExport:(tenant:string,stop:string,basisDigest:string,reviewId:string,signal?:AbortSignal)=>
    foodRegisterFetch<FoodStopLedgerExport>(tenant,'/stop-ledgers/'+encodeURIComponent(stop)+'/review-export?'+
      new URLSearchParams({basisDigest,reviewId}).toString(),'GET',undefined,signal),
  stopLedgerCandidates:(tenant:string,stop:string,after?:string)=>
    foodRegisterFetch<{drawers:FoodStopLedgerDrawer[];nextCursor:string|null}>(tenant,
      '/stop-ledgers/'+encodeURIComponent(stop)+'/candidates'+registerParams(after)),
  allocateStopDrawer:(tenant:string,stop:string,drawer:string,id:string,command:{action:'link'|'unlink';revision:number;reason:string})=>
    foodRegisterFetch<{id:string;revision:number;stopId:string;drawerId:string;action:'link'|'unlink';reason:string;recordedAt:string}>(tenant,'/stop-ledgers/'+encodeURIComponent(stop)+'/drawers/'+
      encodeURIComponent(drawer)+'/'+encodeURIComponent(id),'PUT',command),
  confirmStopLedger:(tenant:string,stop:string,id:string,command:{basisDigest:string;allCashDrawers:true;reason:string})=>
    foodRegisterFetch<{id:string;basisDigest:string;contributionCents:number;reviewedAt:string}>(tenant,'/stop-ledgers/'+encodeURIComponent(stop)+'/reviews/'+
      encodeURIComponent(id),'PUT',command),
  stockSaleUsage:(tenant:string,station:string,after?:string,outcome?:'exceptions')=>{
    const query=new URLSearchParams();
    if(after)query.set('after',after);
    if(outcome)query.set('outcome',outcome);
    return foodRegisterFetch<{entries:FoodSaleUsageEntry[];nextCursor:string|null}>(tenant,stockPath(station)+'/sale-usage'+(query.size?'?'+query:''));
  },
  stockExceptionRecount:(tenant:string,station:string,receipt:string,signal?:AbortSignal)=>
    foodRegisterFetch<FoodExceptionRecountPlan>(tenant,stockPath(station)+'/sale-usage/'+encodeURIComponent(receipt)+'/recount','GET',undefined,signal),
  stockExceptionFollowup:(tenant:string,station:string,receipt:string,recountCommandId?:string)=>foodRegisterFetch<import('../components/industry/FoodTruckExceptionFollowup').FollowupDesk>(tenant,stockPath(station)+'/sale-usage/'+encodeURIComponent(receipt)+'/recount/followup'+(recountCommandId?'?'+new URLSearchParams({recountCommandId}):'')),
  saveStockExceptionFollowup:(tenant:string,station:string,receipt:string,commandId:string,input:import('../components/industry/FoodTruckExceptionFollowup').FollowupInput)=>foodRegisterFetch<import('../components/industry/FoodTruckExceptionFollowup').FollowupReceipt>(tenant,stockPath(station)+'/sale-usage/'+encodeURIComponent(receipt)+'/recount/followup/'+encodeURIComponent(commandId),'PUT',input),
  stockExceptionRecountReceipt:(tenant:string,station:string,receipt:string,command:string)=>
    foodRegisterFetch<FoodExceptionRecountReceipt>(tenant,stockPath(station)+'/sale-usage/'+encodeURIComponent(receipt)+'/recount/'+encodeURIComponent(command)),
  saveStockExceptionRecount:(tenant:string,station:string,receipt:string,command:string,input:FoodExceptionRecountInput)=>
    foodRegisterFetch<FoodExceptionRecountRecorded>(tenant,stockPath(station)+'/sale-usage/'+encodeURIComponent(receipt)+'/recount/'+encodeURIComponent(command),'PUT',input),
  stockMovements:(tenant:string,station:string,ingredient:string,after?:string)=>
    foodRegisterFetch<{movements:FoodStockMovement[];nextCursor:string|null}>(tenant,
      stockIngredient(station,ingredient)+'/movements'+registerParams(after)),
  saveStockMovement:(tenant:string,station:string,ingredient:string,id:string,command:FoodStockMovementInput)=>
    foodRegisterFetch<FoodStockMovement>(tenant,stockIngredient(station,ingredient)+'/movements/'+encodeURIComponent(id),'PUT',command),
  nextUnfinishedPrepRun:(tenant:string,station:string)=>foodRegisterFetch<{run:FoodPrepRun|null}>(tenant,stockPath(station)+'/prep-runs/next-unfinished'),
  prepRuns:(tenant:string,station:string)=>foodRegisterFetch<{runs:FoodPrepRun[];more:boolean}>(tenant,stockPath(station)+'/prep-runs'),
  savePrepRun:(tenant:string,station:string,id:string,input:{menuId:string;basis:string;reference:string;internalOnly:true;lines:FoodPrepPlanLine[]})=>
    foodRegisterFetch<FoodPrepRun>(tenant,stockPath(station)+'/prep-runs/'+encodeURIComponent(id),'PUT',input),
  cancelPrepRun:(tenant:string,station:string,runId:string,id:string,input:FoodPrepRunCancelInput)=>foodRegisterFetch<FoodPrepRunCancellation>(tenant,stockPath(station)+'/prep-runs/'+encodeURIComponent(runId)+'/cancellation/'+encodeURIComponent(id),'PUT',input),
  recordPrepRunMeasurement:(tenant:string,station:string,runId:string,id:string,input:FoodPrepRunMeasurementInput)=>
    foodRegisterFetch<FoodPrepRunMeasurement>(tenant,stockPath(station)+'/prep-runs/'+encodeURIComponent(runId)+'/measurement/'+encodeURIComponent(id),'PUT',input),
  prepCostSources:(tenant:string,station:string,menu:string,input:{lines:FoodPrepPlanLine[];basis:string})=>foodRegisterFetch<FoodPrepCostSources>(tenant,stockPath(station)+'/menus/'+encodeURIComponent(menu)+'/prep-cost-sources','POST',input),
  prepIngredientPlan:(tenant:string,station:string,menu:string,lines:FoodPrepPlanLine[],signal?:AbortSignal)=>
    foodRegisterFetch<FoodPrepIngredientPlan>(tenant,stockPath(station)+'/menus/'+encodeURIComponent(menu)+'/prep-plan','POST',{lines},signal),
  modifierRecipeCarryForward:(tenant:string,station:string,menu:string,itemId:string,variantId:string,modifierIds:string[])=>foodRegisterFetch<{stationId:string;menuId:string;itemId:string;variantId:string;modifierIds:string[];candidates:(FoodModifierRecipe&{sourceMenuLabel:string;sourceItemName:string;sourceVariantName:string;sourceOptionNames:string[]})[]}>(tenant,stockPath(station)+'/menus/'+encodeURIComponent(menu)+'/modifier-recipes/carry-forward?'+new URLSearchParams({itemId,variantId,modifierIds:modifierIds.join(',')})),
  modifierRecipe:(tenant:string,station:string,menu:string,itemId:string,variantId:string,modifierIds:string[])=>foodRegisterFetch<{recipe:FoodModifierRecipe|null}>(tenant,
    stockPath(station)+'/menus/'+encodeURIComponent(menu)+'/modifier-recipes?'+new URLSearchParams({itemId,variantId,modifierIds:modifierIds.join(',')})),
  publishModifierRecipe:(tenant:string,station:string,menu:string,id:string,input:FoodModifierRecipeInput)=>foodRegisterFetch<FoodModifierRecipe>(tenant,
    stockPath(station)+'/menus/'+encodeURIComponent(menu)+'/modifier-recipes/'+encodeURIComponent(id),'PUT',input),
  recipes:(tenant:string,station:string,menu:string,itemId:string,variantId:string,after?:string)=>
    foodRegisterFetch<{recipes:FoodRecipe[];nextCursor:string|null}>(tenant,
      stockRecipes(station,menu)+'?'+new URLSearchParams({itemId,variantId,...(after?{after}:{})})),
  recipeCarryForward:(tenant:string,station:string,menu:string,itemId:string,variantId:string)=>foodRegisterFetch<{stationId:string;menuId:string;itemId:string;variantId:string;candidates:(FoodRecipe&{sourceMenuLabel:string;sourceItemName:string;sourceVariantName:string})[]}>(tenant,stockRecipes(station,menu)+'/carry-forward?'+new URLSearchParams({itemId,variantId})),
  publishRecipe:(tenant:string,station:string,menu:string,id:string,command:FoodRecipeInput)=>
    foodRegisterFetch<FoodRecipe>(tenant,stockRecipes(station,menu)+'/'+encodeURIComponent(id),'PUT',command),
  reviewedPickupRemoval:(tenant:string,station:string,code:string,commandId:string,input:Pick<import('./food-pickup-staff-queue').FoodPickupRemovalInput,'expectedActorId'|'expectedState'>)=>foodRegisterFetch<{tenantId:string;stationId:string;actorId:string;code:string;commandId:string;state:'recorded'|'not_recorded';retryAllowed:boolean;receipt:import('./food-pickup-staff-queue').FoodPickupRemovalReceipt|null}>(tenant,'/stations/'+encodeURIComponent(station)+'/pickup-display/entries/'+encodeURIComponent(code)+'/reviewed-removal/'+encodeURIComponent(commandId)+'?'+new URLSearchParams(input).toString(),'GET'),
  removeReviewedPickup:(tenant:string,station:string,code:string,commandId:string,input:import('./food-pickup-staff-queue').FoodPickupRemovalInput)=>
    foodRegisterFetch<import('./food-pickup-staff-queue').FoodPickupRemovalReceipt>(tenant,'/stations/'+encodeURIComponent(station)+'/pickup-display/entries/'+encodeURIComponent(code)+'/reviewed-removal/'+encodeURIComponent(commandId),'PUT',input),
  unadmittedPaidPickups:(tenant:string,station:string,signal?:AbortSignal)=>foodRegisterFetch<{stationId:string;entries:{receiptId:string;orderId:string;paidAt:string;ready:boolean}[];truncated:boolean}>(tenant,'/stations/'+encodeURIComponent(station)+'/pickup-display/unadmitted-paid','GET',undefined,signal),
  pickupStaffQueue:(tenant:string,station:string,signal?:AbortSignal)=>
    foodRegisterFetch<import('./food-pickup-staff-queue').FoodPickupStaffQueue>(tenant,'/stations/'+encodeURIComponent(station)+'/pickup-display/staff-queue','GET',undefined,signal),
  pickupBoard:(tenant:string,station:string,signal?:AbortSignal)=>
    foodRegisterFetch<{ready:string[]}>(tenant,'/stations/'+encodeURIComponent(station)+'/pickup-display/board','GET',undefined,signal),
  pickupStatus:(tenant:string,station:string,code:string,signal?:AbortSignal)=>
    foodRegisterFetch<{state:'collected'|'dismissed'|'ready'|'preparing'}>(tenant,
      '/stations/'+encodeURIComponent(station)+'/pickup-display/entries/'+encodeURIComponent(code),'GET',undefined,signal),
  admitPickup:(tenant:string,station:string,receipt:string)=>
    foodRegisterFetch<{code:string}>(tenant,'/stations/'+encodeURIComponent(station)+'/pickup-display/receipts/'+encodeURIComponent(receipt),'PUT',{}),
  admitCurrentPickup:(tenant:string,station:string,receipt:string,signal?:AbortSignal)=>
    foodRegisterFetch<{code:string}>(tenant,'/stations/'+encodeURIComponent(station)+'/pickup-display/receipts/'+encodeURIComponent(receipt)+'?current=1','PUT',{},signal),
  endPickupBatch:(tenant:string,station:string,id:string,input:import('./food-pickup-staff-queue').FoodPickupBatchInput)=>
    foodRegisterFetch<import('./food-pickup-staff-queue').FoodPickupBatchReceipt>(tenant,'/stations/'+encodeURIComponent(station)+'/pickup-display/disposition-batches/'+encodeURIComponent(id),'PUT',input),
  pickupDisposition:(tenant:string,station:string,code:string,command:{action:'collected'|'dismissed';commandId:string;expectedActorId?:string},signal?:AbortSignal)=>
    foodRegisterFetch<{state:'recorded'|'not_recorded';code:string;action:'collected'|'dismissed';commandId:string;actorId:string;tenantId:string;stationId:string;retryAllowed:boolean}>(tenant,
      '/stations/'+encodeURIComponent(station)+'/pickup-display/entries/'+encodeURIComponent(code)+'/disposition?'+new URLSearchParams({action:command.action,commandId:command.commandId,...(command.expectedActorId?{expectedActorId:command.expectedActorId}:{})}).toString(),'GET',undefined,signal),
  endPickup:(tenant:string,station:string,code:string,command:{action:'collected'|'dismissed';commandId:string;expectedActorId?:string},signal?:AbortSignal)=>
    foodRegisterFetch<{code:string;action:'collected'|'dismissed'}>(tenant,
      '/stations/'+encodeURIComponent(station)+'/pickup-display/entries/'+encodeURIComponent(code),'PUT',command,signal),
  customerPickupGrant:(tenant:string,station:string,receipt:string,signal?:AbortSignal)=>
    foodRegisterFetch<{grant:FoodCustomerPickupGrant|null}>(tenant,'/stations/'+encodeURIComponent(station)+'/pickup-display/receipts/'+encodeURIComponent(receipt)+'/customer-status','GET',undefined,signal),
  customerPickupGrantCommand:(tenant:string,station:string,receipt:string,action:'issue'|'verify'|'revoke'|'verify-revoked',
    command:{grantId:string;tokenHash?:string},signal?:AbortSignal)=>
    foodRegisterFetch<FoodCustomerPickupGrant>(tenant,'/stations/'+encodeURIComponent(station)+'/pickup-display/receipts/'+encodeURIComponent(receipt)+'/customer-status/'+action,'POST',command,signal),
  stations: (tenant: string, after?: string, signal?: AbortSignal) =>
    foodRegisterFetch<{stations:FoodRegisterStation[];nextCursor:string|null}>(tenant,'/stations'+registerParams(after),'GET',undefined,signal),
  cashiers:(tenant:string,after?:string,signal?:AbortSignal)=>
    foodRegisterFetch<{cashiers:{id:string;name:string}[];nextCursor:string|null}>(tenant,'/stations/cashiers'+registerParams(after),'GET',undefined,signal),
  cashInputPresets:(tenant:string,station:string,signal?:AbortSignal)=>foodRegisterFetch<FoodCashInputPresetReview>(tenant,'/stations/'+encodeURIComponent(station)+'/cash-input-presets','GET',undefined,signal),
  saveCashInputPresets:(tenant:string,station:string,command:string,input:FoodCashInputPresetInput)=>foodRegisterFetch<FoodCashInputPresetReceipt>(tenant,'/stations/'+encodeURIComponent(station)+'/cash-input-presets/'+encodeURIComponent(command),'PUT',input),
  openingFloatPlan:(tenant:string,station:string,signal?:AbortSignal)=>foodRegisterFetch<FoodOpeningFloatPlanReview>(tenant,'/stations/'+encodeURIComponent(station)+'/opening-float-plan','GET',undefined,signal),
  saveOpeningFloatPlan:(tenant:string,station:string,command:string,input:FoodOpeningFloatPlanInput)=>foodRegisterFetch<FoodOpeningFloatPlanReceipt>(tenant,'/stations/'+encodeURIComponent(station)+'/opening-float-plan/'+encodeURIComponent(command),'PUT',input),
  stationLabelReview:(tenant:string,station:string)=>foodRegisterFetch<FoodRegisterStationLabelReview>(tenant,'/stations/'+encodeURIComponent(station)+'/label-review'),
  renameStationLabel:(tenant:string,station:string,command:string,input:FoodRegisterStationLabelInput)=>foodRegisterFetch<FoodRegisterStationLabelReceipt>(tenant,'/stations/'+encodeURIComponent(station)+'/label-review/'+encodeURIComponent(command),'PUT',input),
  cashierAssignmentReview:(tenant:string,station:string)=>foodRegisterFetch<FoodRegisterCashierReview>(tenant,'/stations/'+encodeURIComponent(station)+'/cashier-assignment'),
  reassignCashier:(tenant:string,station:string,command:string,input:FoodRegisterCashierAssignmentInput)=>foodRegisterFetch<FoodRegisterCashierAssignmentReceipt>(tenant,'/stations/'+encodeURIComponent(station)+'/cashier-assignment/'+encodeURIComponent(command),'PUT',input),
  createStation:(tenant:string,id:string,label:string,cashierId:string)=>
    foodRegisterFetch<{id:string;label:string;cashierId:string}>(tenant,'/stations/'+encodeURIComponent(id),'PUT',{label,cashierId}),
  reviewedRegisterStop:(tenant:string,station:string,signal?:AbortSignal)=>
    foodRegisterFetch<{stationId:string;stop:FoodRegisterReviewedStop|null}>(tenant,'/stations/'+encodeURIComponent(station)+'/reviewed-stop','GET',undefined,signal),
  menu: (tenant: string, station: string, signal?: AbortSignal) =>
    foodRegisterFetch<FoodRegisterMenu>(tenant,'/stations/'+encodeURIComponent(station)+'/menus/active','GET',undefined,signal),
  setFleetAvailability:(tenant:string,id:string,input:FoodFleetAvailabilityInput)=>foodRegisterFetch<FoodFleetAvailabilityReceipt>(tenant,'/stations/fleet-availability/'+encodeURIComponent(id),'PUT',input),
  setAvailabilityBatch:(tenant:string,station:string,id:string,input:FoodRegisterAvailabilityBatchInput)=>
    foodRegisterFetch<FoodRegisterAvailabilityBatchReceipt>(tenant,'/stations/'+encodeURIComponent(station)+'/availability-batches/'+encodeURIComponent(id),'PUT',input),
  setAvailability:(tenant:string,station:string,item:string,command:FoodRegisterAvailabilityCommand)=>
    foodRegisterFetch<FoodRegisterItemAvailability>(tenant,'/stations/'+encodeURIComponent(station)+'/availability/'+encodeURIComponent(item),'PUT',command),
  reviseMenuPrices:(tenant:string,station:string,id:string,input:FoodRegisterPriceRevisionInput)=>foodRegisterFetch<FoodRegisterPriceRevisionReceipt>(tenant,'/stations/'+encodeURIComponent(station)+'/price-revisions/'+encodeURIComponent(id),'PUT',input),
  reviewMenuModifiers:(tenant:string,station:string,id:string,base:string|null,definition:FoodRegisterMenuDefinition)=>
    foodRegisterFetch<FoodModifierReview>(tenant,'/stations/'+encodeURIComponent(station)+'/menus/'+encodeURIComponent(id)+
      '/modifier-review?base='+encodeURIComponent(base??'none'),'POST',definition),
  publishMenu:(tenant:string,station:string,id:string,base:string|null,definition:FoodRegisterMenuDefinition,review?:string)=>
    foodRegisterFetch<Omit<FoodRegisterMenu,'availability'>>(tenant,'/stations/'+encodeURIComponent(station)+'/menus/'+encodeURIComponent(id)+
      '?base='+encodeURIComponent(base??'none')+(review?'&review='+encodeURIComponent(review):''),'PUT',definition),
  open: (tenant: string, station: string, drawer: string, floatCents: number) =>
    foodRegisterFetch<FoodRegisterDrawer>(tenant,'/stations/'+encodeURIComponent(station)+registerDrawer(drawer),'PUT',{floatCents}),
  stationDiscountRequests:(tenant:string,station:string)=>foodRegisterFetch<FoodStationDiscountQueue>(tenant,'/stations/'+encodeURIComponent(station)+'/discount-requests'),
  discountCandidates:(tenant:string,drawer:string,after?:string)=>
    foodRegisterFetch<{tickets:FoodRegisterDiscountCandidate[];nextCursor:string|null}>(tenant,registerDrawer(drawer)+'/discount-candidates'+registerParams(after)),
  voidRequest:(tenant:string,drawer:string,order:string)=>
    foodRegisterFetch<{request:FoodRegisterVoidRequest|null}>(tenant,registerOrder(drawer,order)+'/void-request'),
  createVoidRequest:(tenant:string,drawer:string,order:string,id:string,command:{expectedVersion:number;reason:string})=>
    foodRegisterFetch<FoodRegisterVoidRequest>(tenant,registerOrder(drawer,order)+'/void-request/'+encodeURIComponent(id),'PUT',command),
  voidRequests:(tenant:string,drawer:string,after?:string)=>
    foodRegisterFetch<{requests:FoodRegisterVoidRequest[];nextCursor:string|null}>(tenant,registerDrawer(drawer)+'/void-requests'+registerParams(after)),
  decideVoidRequest:(tenant:string,drawer:string,id:string,command:{basis:string;outcome:'approve'|'decline';reason:string})=>
    foodRegisterFetch<FoodRegisterVoidRequest>(tenant,registerDrawer(drawer)+'/void-requests/'+encodeURIComponent(id),'PUT',command),
  discountRequest:(tenant:string,drawer:string,order:string)=>
    foodRegisterFetch<{request:FoodRegisterDiscountRequest|null}>(tenant,registerOrder(drawer,order)+'/discount-request'),
  createDiscountRequest:(tenant:string,drawer:string,order:string,id:string,command:FoodRegisterApprovalBase & ({amountCents:number}|{compLineIndex:number}))=>
    foodRegisterFetch<FoodRegisterDiscountRequest>(tenant,registerOrder(drawer,order)+'/discount-request/'+encodeURIComponent(id),'PUT',command),
  declineDiscountRequest:(tenant:string,drawer:string,order:string,id:string,command:{expectedVersion:number;reason:string;expectedActorId?:string})=>
    foodRegisterFetch<FoodRegisterDiscountRequest>(tenant,registerOrder(drawer,order)+'/discount-request/'+encodeURIComponent(id)+'/decline','PUT',command),
  approveDiscount:(tenant:string,drawer:string,order:string,id:string,command:FoodRegisterDiscountCommand)=>
    foodRegisterFetch<FoodRegisterDiscountAudit>(tenant,registerOrder(drawer,order)+'/discount/'+encodeURIComponent(id),'PUT',command),
  discountAudit:(tenant:string,drawer:string,order:string)=>
    foodRegisterFetch<FoodRegisterDiscountAudit>(tenant,registerOrder(drawer,order)+'/discount'),
  order:(tenant:string,drawer:string,order:string,signal?:AbortSignal)=>
    foodRegisterFetch<FoodRegisterOrder&{drawerId:string;stationId:string;menuId:string;note:string}>(tenant,registerOrder(drawer,order),'GET',undefined,signal),
  orders: (tenant: string,drawer: string,after?: string,signal?: AbortSignal) =>
    foodRegisterFetch<{orders:FoodRegisterOrder[];nextCursor:string|null}>(tenant,registerDrawer(drawer)+'/orders'+registerParams(after),'GET',undefined,signal),
  heldCorrection:(tenant:string,drawer:string,order:string,commandId?:string)=>foodRegisterFetch<FoodHeldCorrection>(tenant,
    registerOrder(drawer,order)+'/correction'+(commandId?'?commandId='+encodeURIComponent(commandId):'')),
  replaceHeld:(tenant:string,drawer:string,order:string,commandId:string,input:FoodHeldCorrectionInput)=>
    foodRegisterFetch<FoodHeldCorrectionRecorded>(tenant,registerOrder(drawer,order)+'/correction/'+encodeURIComponent(commandId),'PUT',input),
  cancelHeldCorrection:(tenant:string,drawer:string,order:string,commandId:string,expectedVersion:number)=>
    foodRegisterFetch<FoodHeldCorrectionRecorded|FoodHeldCorrectionCancelled>(tenant,registerOrder(drawer,order)+'/correction/'+encodeURIComponent(commandId)+'/cancel','PUT',{expectedVersion}),
  create: (tenant: string, drawer: string, id: string, order: FoodRegisterOrderInput) =>
    foodRegisterFetch<FoodRegisterOrder>(tenant,registerOrder(drawer,id),'PUT',order),
  cash: (tenant: string, drawer: string, id: string, command: FoodRegisterCashCommand) =>
    foodRegisterFetch<FoodRegisterCashResult>(tenant,registerOrder(drawer,id)+'/cash','POST',command),
  partialCash:(tenant:string,drawer:string,order?:string)=>foodRegisterFetch<FoodPartialCashQueue>(tenant,
    registerDrawer(drawer)+'/partial-cash'+(order?'?orderId='+encodeURIComponent(order):'')),
  cashReadback:(tenant:string,drawer:string,order:string,operationId:string)=>
    foodRegisterFetch<FoodRegisterCashReadback>(tenant,registerOrder(drawer,order)+'/cash/'+encodeURIComponent(operationId)),
  void: (tenant: string, drawer: string, id: string, expectedVersion: number, reason: string) =>
    foodRegisterFetch<unknown>(tenant,registerOrder(drawer,id)+'/void','PUT',{expectedVersion,reason}),
  repeatReceiptSelections:(tenant:string,drawer:string,receipt:string)=>foodRegisterFetch<{orderId:string;drawerId:string;stationId:string;receiptId:string;sourceMenuId:string;lines:FoodRegisterSelection[]}>(tenant,registerDrawer(drawer)+'/receipts/'+encodeURIComponent(receipt)+'/repeat-selections'),
  receipt: (tenant: string, drawer: string, id: string) =>
    foodRegisterFetch<FoodRegisterReceipt & Pick<FoodRegisterDrawerReceiptSummary,'stationId'>>(
      tenant,registerDrawer(drawer)+'/receipts/'+encodeURIComponent(id)),
  receiptRefunds:(tenant:string,drawer:string,receipt:string,after?:string)=>
    foodRegisterFetch<FoodRegisterRefundPage>(tenant,registerDrawer(drawer)+'/receipts/'+encodeURIComponent(receipt)+'/cash-refunds'+registerParams(after)),
  stationRefundRequests:(tenant:string,station:string)=>foodRegisterFetch<FoodStationRefundQueue>(tenant,'/stations/'+encodeURIComponent(station)+'/cash-refund-requests'),
  readCashRefundRequest:(tenant:string,drawer:string,receipt:string)=>
    foodRegisterFetch<FoodCashRefundRequestDesk>(tenant,registerDrawer(drawer)+'/receipts/'+encodeURIComponent(receipt)+'/cash-refund-request'),
  createCashRefundRequest:(tenant:string,drawer:string,receipt:string,id:string,input:FoodCashRefundRequestInput)=>
    foodRegisterFetch<FoodCashRefundRequest>(tenant,registerDrawer(drawer)+'/receipts/'+encodeURIComponent(receipt)+'/cash-refund-request/'+encodeURIComponent(id),'PUT',input),
  readExactCashRefundRequest:(tenant:string,drawer:string,receipt:string,id:string,kind:'request'|'decision',expectedActorId?:string)=>
    foodRegisterFetch<{actorId:string;request:FoodCashRefundRequest}>(tenant,registerDrawer(drawer)+'/receipts/'+encodeURIComponent(receipt)+'/cash-refund-request/'+encodeURIComponent(id)+'?kind='+kind+(expectedActorId?'&expectedActorId='+encodeURIComponent(expectedActorId):'')),
  decideCashRefundRequest:(tenant:string,drawer:string,receipt:string,id:string,input:FoodCashRefundDecisionInput)=>
    foodRegisterFetch<FoodCashRefundRequest>(tenant,registerDrawer(drawer)+'/receipts/'+encodeURIComponent(receipt)+'/cash-refund-request/'+encodeURIComponent(id)+'/decision','PUT',input),
  savedReceiptRefund:(tenant:string,drawer:string,receipt:string,id:string)=>foodRegisterFetch<FoodRegisterRefund>(tenant,registerDrawer(drawer)+'/receipts/'+encodeURIComponent(receipt)+'/cash-refunds/'+encodeURIComponent(id)),
  recordReceiptRefund:(tenant:string,drawer:string,receipt:string,id:string,command:FoodRegisterRefundInput)=>
    foodRegisterFetch<FoodRegisterRefund>(tenant,registerDrawer(drawer)+'/receipts/'+encodeURIComponent(receipt)+'/cash-refunds/'+encodeURIComponent(id),'PUT',command),
  receipts: (tenant: string, drawer: string, after?: string) =>
    foodRegisterFetch<{receipts:FoodRegisterDrawerReceiptSummary[];nextCursor:string|null}>(tenant,registerDrawer(drawer)+'/receipts'+registerParams(after)),
  voidReviews:(tenant:string,station:string,drawer:string,after?:string)=>
    foodRegisterFetch<{entries:FoodVoidReview[];nextCursor:string|null}>(tenant,'/stations/'+encodeURIComponent(station)+'/history/'+encodeURIComponent(drawer)+'/void-review'+registerParams(after)),
  sealVoidReview:(tenant:string,station:string,drawer:string,order:string,id:string,input:FoodVoidReviewInput)=>
    foodRegisterFetch<NonNullable<FoodVoidReview['review']>>(tenant,'/stations/'+encodeURIComponent(station)+'/history/'+encodeURIComponent(drawer)+
      '/void-review/'+encodeURIComponent(order)+'/'+encodeURIComponent(id),'PUT',input),
  safeDrops:(tenant:string,station:string,drawer:string,after?:string)=>
    foodRegisterFetch<{drops:FoodSafeDrop[];nextCursor:string|null}>(tenant,'/stations/'+encodeURIComponent(station)+'/history/'+encodeURIComponent(drawer)+'/safe-drops'+registerParams(after)),
  safeDropHandoffSummary:(tenant:string,station:string,drawer:string,signal?:AbortSignal)=>
    foodRegisterFetch<FoodSafeDropHandoffSummary>(tenant,'/stations/'+encodeURIComponent(station)+'/history/'+encodeURIComponent(drawer)+
      '/safe-drops/handoff-summary','GET',undefined,signal),
  exactSafeDrop:(tenant:string,station:string,drawer:string,movement:string,signal?:AbortSignal)=>
    foodRegisterFetch<{drops:FoodSafeDrop[];nextCursor:string|null}>(tenant,'/stations/'+encodeURIComponent(station)+'/history/'+encodeURIComponent(drawer)+
      '/safe-drops?movementId='+encodeURIComponent(movement),'GET',undefined,signal),
  safeDropCommandReceipt:(tenant:string,station:string,drawer:string,movement:string,command:string)=>
    foodRegisterFetch<FoodSafeDropCommandReceipt>(tenant,'/stations/'+encodeURIComponent(station)+'/history/'+encodeURIComponent(drawer)+
      '/safe-drops/'+encodeURIComponent(movement)+'/'+encodeURIComponent(command),'GET'),
  acceptSafeDrop:(tenant:string,station:string,drawer:string,movement:string,command:string,input:FoodSafeDropInput)=>
    foodRegisterFetch<NonNullable<FoodSafeDrop['evidence']>>(tenant,'/stations/'+encodeURIComponent(station)+'/history/'+encodeURIComponent(drawer)+
      '/safe-drops/'+encodeURIComponent(movement)+'/'+encodeURIComponent(command),'PUT',input),
  shiftJournal:(tenant:string,station:string,drawer:string,after?:string)=>
    foodRegisterFetch<import('./food-shift-journal').FoodShiftJournal>(tenant,'/stations/'+encodeURIComponent(station)+'/history/'+encodeURIComponent(drawer)+'/journal'+registerParams(after)),
  recordShiftJournal:(tenant:string,station:string,drawer:string,command:string,input:import('./food-shift-journal').FoodShiftJournalInput)=>
    foodRegisterFetch<import('./food-shift-journal').FoodShiftJournalReview>(tenant,'/stations/'+encodeURIComponent(station)+'/history/'+encodeURIComponent(drawer)+'/journal/'+encodeURIComponent(command),'PUT',input),
  cashCustodyManifest:(tenant:string,station:string,drawer:string)=>
    foodRegisterFetch<import('./food-shift-journal').FoodCashCustodyManifestDesk>(tenant,'/stations/'+encodeURIComponent(station)+'/history/'+encodeURIComponent(drawer)+'/custody-manifest'),
  prepareCashCustodyManifest:(tenant:string,station:string,drawer:string,command:string,input:import('./food-shift-journal').FoodCashCustodyManifestInput)=>
    foodRegisterFetch<import('./food-shift-journal').FoodCashCustodyManifestReceipt>(tenant,'/stations/'+encodeURIComponent(station)+'/history/'+encodeURIComponent(drawer)+'/custody-manifest/'+encodeURIComponent(command),'PUT',input),
  offlineIncident:(tenant:string,station:string,drawer:string)=>
    foodRegisterFetch<FoodOfflineIncidentDesk>(tenant,'/stations/'+encodeURIComponent(station)+'/drawers/'+encodeURIComponent(drawer)+'/offline-incident'),
  recordOfflineIncident:(tenant:string,station:string,drawer:string,command:string,input:FoodOfflineIncidentInput)=>
    foodRegisterFetch<FoodOfflineIncidentEntry>(tenant,'/stations/'+encodeURIComponent(station)+'/drawers/'+encodeURIComponent(drawer)+'/offline-incident/'+encodeURIComponent(command),'PUT',input),
  cashDepositEvidence:(tenant:string,station:string,drawer:string)=>
    foodRegisterFetch<import('./food-shift-journal').FoodCashDepositEvidenceDesk>(tenant,'/stations/'+encodeURIComponent(station)+'/history/'+encodeURIComponent(drawer)+'/custody-manifest/external-deposit-evidence'),
  recordCashDepositEvidence:(tenant:string,station:string,drawer:string,command:string,input:import('./food-shift-journal').FoodCashDepositEvidenceInput)=>
    foodRegisterFetch<import('./food-shift-journal').FoodCashDepositEvidenceReceipt>(tenant,'/stations/'+encodeURIComponent(station)+'/history/'+encodeURIComponent(drawer)+'/custody-manifest/external-deposit-evidence/'+encodeURIComponent(command),'PUT',input),
  shiftDrawerHandoff:(tenant:string,station:string,drawer:string)=>
    foodRegisterFetch<import('./food-shift-journal').FoodShiftHandoff>(tenant,'/stations/'+encodeURIComponent(station)+'/history/'+encodeURIComponent(drawer)+'/drawer-handoff'),
  receiveShiftDrawerHandoffBatch:(tenant:string,station:string,command:string,input:import('./food-shift-journal').FoodShiftHandoffBatchInput)=>
    foodRegisterFetch<import('./food-shift-journal').FoodShiftHandoffBatchReceipt>(tenant,'/stations/'+encodeURIComponent(station)+'/history/drawer-handoff-batches/'+encodeURIComponent(command),'PUT',input),
  receiveShiftDrawerHandoff:(tenant:string,station:string,drawer:string,command:string,input:import('./food-shift-journal').FoodShiftHandoffInput)=>
    foodRegisterFetch<import('./food-shift-journal').FoodShiftHandoffReceipt>(tenant,'/stations/'+encodeURIComponent(station)+'/history/'+encodeURIComponent(drawer)+'/drawer-handoff/'+encodeURIComponent(command),'PUT',input),
  shiftDrawerHandoffFollowups:(tenant:string,station:string,drawer:string,after?:string)=>
    foodRegisterFetch<import('./food-shift-journal').FoodShiftHandoffFollowupDesk>(tenant,'/stations/'+encodeURIComponent(station)+'/history/'+encodeURIComponent(drawer)+'/drawer-handoff/followups'+registerParams(after)),
  recordShiftDrawerHandoffFollowup:(tenant:string,station:string,drawer:string,command:string,input:import('./food-shift-journal').FoodShiftHandoffFollowupInput)=>
    foodRegisterFetch<import('./food-shift-journal').FoodShiftHandoffFollowup>(tenant,'/stations/'+encodeURIComponent(station)+'/history/'+encodeURIComponent(drawer)+'/drawer-handoff/followups/'+encodeURIComponent(command),'PUT',input),
  shiftDiscrepancy:(tenant:string,station:string,drawer:string)=>
    foodRegisterFetch<FoodShiftDiscrepancy>(tenant,'/stations/'+encodeURIComponent(station)+'/history/'+encodeURIComponent(drawer)+'/discrepancy'),
  reviewShiftDiscrepancy:(tenant:string,station:string,drawer:string,command:string,input:FoodShiftDiscrepancyInput)=>
    foodRegisterFetch<FoodShiftDiscrepancyReview>(tenant,'/stations/'+encodeURIComponent(station)+'/history/'+encodeURIComponent(drawer)+
      '/discrepancy/'+encodeURIComponent(command),'PUT',input),
  closedShiftExport:(tenant:string,station:string,drawer:string)=>
    foodRegisterFetch<import('./food-shift-export').FoodShiftExport>(tenant,
      '/stations/'+encodeURIComponent(station)+'/history/'+encodeURIComponent(drawer)+'/close-export'),
  stationDailyClose:(tenant:string,station:string,day:string,signal?:AbortSignal,timezone?:string)=>
    foodRegisterFetch<import('./food-station-close-day').StationCloseDay>(tenant,'/stations/'+encodeURIComponent(station)+
      '/history/daily-close?day='+encodeURIComponent(day)+(timezone?'&timezone='+encodeURIComponent(timezone):''),'GET',undefined,signal),
  closedShifts:(tenant:string,station:string,after?:string)=>
    foodRegisterFetch<{shifts:FoodRegisterShift[];nextCursor:string|null}>(tenant,'/stations/'+encodeURIComponent(station)+'/history'+registerParams(after)),
  refundSplitEvidence:(tenant:string,station:string,drawer:string,receipt:string,refund:string)=>
    foodRegisterFetch<import('./food-refund-split').FoodRefundSplit>(tenant,'/stations/'+encodeURIComponent(station)+
      '/drawers/'+encodeURIComponent(drawer)+'/receipts/'+encodeURIComponent(receipt)+'/cash-refunds/'+encodeURIComponent(refund)+'/split-evidence'),
  recordRefundSplitEvidence:(tenant:string,station:string,drawer:string,receipt:string,refund:string,key:string,input:import('./food-refund-split').FoodRefundSplitInput)=>
    foodRegisterFetch<NonNullable<import('./food-refund-split').FoodRefundSplit['split']>>(tenant,'/stations/'+encodeURIComponent(station)+
      '/drawers/'+encodeURIComponent(drawer)+'/receipts/'+encodeURIComponent(receipt)+'/cash-refunds/'+encodeURIComponent(refund)+
      '/split-evidence/'+encodeURIComponent(key),'PUT',input),
  refundAcknowledgment:(tenant:string,station:string,drawer:string,receipt:string,refund:string,signal?:AbortSignal)=>
    foodRegisterFetch<import('./food-refund-acknowledgment').RefundAcknowledgment>(tenant,'/stations/'+encodeURIComponent(station)+
      '/drawers/'+encodeURIComponent(drawer)+'/receipts/'+encodeURIComponent(receipt)+'/cash-refunds/'+encodeURIComponent(refund)+
      '/acknowledgment','GET',undefined,signal),
  stationReceiptHistory:(tenant:string,station:string,query:FoodReceiptHistoryQuery,after?:string)=>
    foodRegisterFetch<{receipts:FoodReceiptHistorySummary[];nextCursor:string|null}>(tenant,'/stations/'+encodeURIComponent(station)+'/receipt-history?'+
      new URLSearchParams({...query,...(after?{after}:{})}).toString()),
  stationReceipt:(tenant:string,station:string,kind:'receiptId'|'orderId',reference:string)=>
    foodRegisterFetch<FoodStationReceiptLookup>(tenant,'/stations/'+encodeURIComponent(station)+'/receipt-lookup?'+kind+'='+encodeURIComponent(reference)+'&cashRefund=1'),
  closedShiftMovements:(tenant:string,station:string,drawer:string,after?:string)=>
    foodRegisterFetch<{movements:FoodRegisterMovementAudit[];nextCursor:string|null}>(tenant,
      '/stations/'+encodeURIComponent(station)+'/history/'+encodeURIComponent(drawer)+'/movements'+registerParams(after)),
  reviewBlindClose:(tenant:string,drawer:string)=>foodRegisterFetch<{drawerId:string;basis:string;heldTickets:number;offlinePending:boolean;ready:boolean;pendingPickupCodes?:string[];unadmittedPickupCount?:number;pendingRefundRequests?:number}>(tenant,registerDrawer(drawer)+'/close/review'),
  close: (tenant: string, drawer: string, countedCents:number,reviewBasis?:string) =>
    foodRegisterFetch<FoodRegisterCloseReceipt>(tenant,registerDrawer(drawer)+'/close','PUT',{countedCents,...(reviewBasis?{reviewBasis}:{})}),
  savedClose: (tenant:string,drawer:string)=>foodRegisterFetch<FoodRegisterCloseReceipt>(tenant,registerDrawer(drawer)+'/close'),
  savedMovement: (tenant:string,drawer:string,id:string) => foodRegisterFetch<FoodRegisterMovementInput&{id:string;movedAt:string;actorId:string}>(tenant,registerDrawer(drawer)+'/movements/'+encodeURIComponent(id)),
  move: (tenant: string, drawer: string, id: string, command:FoodRegisterMovementInput) =>
    foodRegisterFetch<FoodRegisterMovementInput&{id:string;movedAt:string}>(tenant,registerDrawer(drawer)+'/movements/'+encodeURIComponent(id),'PUT',command),
};
