import { sql } from 'drizzle-orm';
import { db } from '../db.js';
import { OpenAiProvider, type AiProvider } from './ai-provider.js';
import { resolveEncryptedSecretReference } from './shared-secret-vault.js';

const PROVIDER_KEY = 'operatoros-tenant-openai';
const PURPOSE = 'provider:ai:operatoros-tenant-openai';

export async function resolveWorkspaceOpenAi(
  scope: { tenantId: string; canManageAi: boolean },
): Promise<AiProvider> {
  const missing = () => Object.assign(new Error('Workspace AI provider setup required'), {
    code: 'TENANT_AI_SETUP_REQUIRED',
  });
  if (!scope.tenantId) throw missing();
  const result = await db.execute(sql`
    SELECT secret_reference_id
    FROM shared_provider_configs
    WHERE tenant_id = ${scope.tenantId}
      AND module_id IS NULL AND scope_key = 'tenant'
      AND provider_key = ${PROVIDER_KEY} AND provider_kind = 'ai'
      AND mode = 'live' AND secret_reference_id IS NOT NULL
    LIMIT 1
  `);
  const id = result.rows[0]?.secret_reference_id;
  if (typeof id !== 'string') throw missing();
  const key = await resolveEncryptedSecretReference({
    id,
    tenantId: scope.tenantId,
    tenantWideOnly: true,
    purpose: PURPOSE,
  });
  if (!key || !/^sk-[A-Za-z0-9_-]{12,232}$/.test(key)) throw missing();
  return new OpenAiProvider(key);
}