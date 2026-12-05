import { and, eq, inArray, isNull } from 'drizzle-orm';
import { db } from '../db.js';
import { modules } from '../schema.js';
import { INDUSTRY_BOARDS } from '@operatoros/sdk/native-industry-boards';

// Native routes use the parent session. No SSO client or entitlement receiver is created.
const nativeCatalog = [
  { slug: 'church-ops', name: 'Church Ops', description: 'Plan services and track volunteer coverage.', ord: 120 },
  { slug: 'consignment', name: 'Consignment', description: 'Receive items and track inventory stages.', ord: 121 },
  { slug: 'permit-warranty', name: INDUSTRY_BOARDS['permit-warranty'].name, description: INDUSTRY_BOARDS['permit-warranty'].summary, ord: 122 },
  { slug: 'food-truck-ops', name: INDUSTRY_BOARDS['food-truck-ops'].name, description: INDUSTRY_BOARDS['food-truck-ops'].summary, ord: 123 },
  { slug: 'hoa-property-management', name: INDUSTRY_BOARDS['hoa-property-management'].name, description: INDUSTRY_BOARDS['hoa-property-management'].summary, ord: 124 },
  { slug: 'pet-service-manager', name: INDUSTRY_BOARDS['pet-service-manager'].name, description: INDUSTRY_BOARDS['pet-service-manager'].summary, ord: 125 },
] as const;
// Intentionally not part of the incumbent starter/pro/elite plan map.
const nativePlanMin = 'operatoros-v2';
const nativeCategory = 'industry';
const isV2CatalogOptedIn = () => process.env.OPERATOROS_V2_SUBSCRIPTION_ACCESS === '1';

function launchPath(slug: typeof nativeCatalog[number]['slug']) {
  return '/app/apps/' + slug;
}

async function verifyCatalog(reader: Pick<typeof db, 'select'>) {
  const rows = await reader.select({
    slug: modules.slug, baseUrl: modules.baseUrl, category: modules.category,
    planMin: modules.planMin, entitlementWebhookUrl: modules.entitlementWebhookUrl, status: modules.status,
  }).from(modules).where(and(inArray(modules.slug, nativeCatalog.map(m => m.slug)), isNull(modules.archivedAt)));
  for (const spec of nativeCatalog) {
    const row = rows.find(item => item.slug === spec.slug);
    if (!row || row.baseUrl !== launchPath(spec.slug) || row.category !== nativeCategory ||
        row.planMin !== nativePlanMin || row.entitlementWebhookUrl !== null) {
      throw new Error('NATIVE_V2_CATALOG_NOT_READY:' + spec.slug);
    }
    if (isV2CatalogOptedIn() && row.status !== 'beta' && row.status !== 'live' && row.status !== 'active') {
      throw new Error('NATIVE_V2_CATALOG_NOT_LAUNCHABLE:' + spec.slug);
    }
  }
}

export async function verifyNativeV2Catalog(): Promise<void> {
  await verifyCatalog(db);
}

export async function seedNativeV2Catalog(): Promise<void> {
  await db.transaction(async tx => {
    await tx.insert(modules).values(nativeCatalog.map(spec => ({
      ...spec, baseUrl: launchPath(spec.slug), category: nativeCategory,
      status: 'coming_soon', planMin: nativePlanMin,
    }))).onConflictDoNothing({ target: modules.slug });
    if (isV2CatalogOptedIn()) {
      // Activate only our own managed native rows. Never override a global shutdown.
      for (const spec of nativeCatalog) {
        await tx.update(modules).set({ status: 'beta' }).where(and(
          eq(modules.slug, spec.slug), eq(modules.baseUrl, launchPath(spec.slug)),
          eq(modules.category, nativeCategory), eq(modules.planMin, nativePlanMin),
          eq(modules.status, 'coming_soon'), isNull(modules.archivedAt),
          isNull(modules.entitlementWebhookUrl),
        ));
      }
    }
    await verifyCatalog(tx);
  });
}
