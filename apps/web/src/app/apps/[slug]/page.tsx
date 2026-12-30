'use client';

import React, { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { ExternalLink, ArrowLeft, AlertTriangle } from 'lucide-react';
import { semantic, space, fontSize, radius, cardStyle } from '@/lib/design-tokens';
import { getActiveTenantId, moduleApi } from '@/lib/auth';
import AuthProvider, { useAuth } from '@/components/AuthProvider';
import TenantProvider, { useTenant } from '@/components/TenantProvider';
import { ToastProvider } from '@/components/Toast';
import ContactLink from '@/components/ContactLink';
import LoginPage from '@/components/pages/LoginPage';
import OperatorLoader from '@/components/brand/OperatorLoader';
import StudyForgeRouteShell from '@/components/module-shells/StudyForgeRouteShell';
import NinjaLaunchKitRouteShell from '@/components/module-shells/NinjaLaunchKitRouteShell';
import CallCommandShell from '@/components/module-shells/CallCommandShell';
import NinjamationRouteShell from '@/components/module-shells/NinjamationRouteShell';
import OutCallShell from '@/components/module-shells/OutCallShell';
import TechDeckShell from '@/components/module-shells/TechDeckShell';
import PulseDeskShell from '@/components/module-shells/PulseDeskShell';
import TradeFlowKitShell from '@/components/module-shells/TradeFlowKitShell';
import NinjaPoolHallRouteShell from '@/components/module-shells/NinjaPoolHallRouteShell';
import TorqueShedWorkspace from '@/components/module-shells/TorqueShedWorkspace';
import FaultlineLabShell from '@/components/module-shells/FaultlineLabShell';
import BrandForgeRouteShell from '@/components/module-shells/BrandForgeRouteShell';
import SnapProofShell from '@/components/module-shells/SnapProofShell';
import ChurchReadinessShell from '@/components/module-shells/ChurchReadinessShell';
import ConsignmentIntakeShell from '@/components/module-shells/ConsignmentIntakeShell';
import { nativeIndustryShell } from '@/components/module-shells/NativeIndustryBoardShell';
import IndustryExperience, { isIndustryOperationsSlug } from '@/components/industry/IndustryExperience';
import FieldNodeShell from '@/components/module-shells/FieldNodeShell';
import OperatorOSEcosystemHeader from '@/components/module-shells/OperatorOSEcosystemHeader';
import TrialConversionNotice from '@/components/TrialConversionNotice';
import TenantMessenger from '@/components/TenantMessenger';
import ModuleLaunchLink from '@/components/ModuleLaunchLink';
import { useModuleDeepLinkTarget } from './ModuleDeepLinkTarget';
import { buildOperatorOSHelpUrl, DEFAULT_OPERATOROS_NAVIGATION_URLS } from '../../../../../../packages/modules/navigation.js';
import { ModuleAccessProvider, type ModuleAccessLevel } from '@/components/ModuleAccessContext';

// Mirrors the server's UserModuleSummary shape returned by
// GET /v1/modules/:slug. Defined inline (rather than imported from the
// API package) because the web app is a separate workspace and this is
// the only consumer; if a third surface ever needs it, promote to SDK.
interface UserModuleSummary {
  module: {
    slug: string;
    name: string;
    description?: string | null;
    baseUrl: string;
    status: string;
  };
  unlocked: boolean;
  cta: 'open' | 'launch' | 'upgrade' | 'buy_addon' | 'coming_soon' | string;
  reason?: string;
  module_access_level: ModuleAccessLevel;
}

const POLISHED_SHELLS: Record<string, React.ComponentType<{ baseUrl?: string; routePath?: string; contextualMessenger?: React.ReactNode }>> = {
  'techdeck':         TechDeckShell,
  'pulsedesk':        PulseDeskShell,
  'tradeflowkit':     TradeFlowKitShell,
  'studyforge-ai':    StudyForgeRouteShell,
  'ninja-launch-kit': NinjaLaunchKitRouteShell,
  'callcommand-ai':   CallCommandShell,
  'ninjamation':      NinjamationRouteShell,
  'outcall':          OutCallShell,
  'ninja-pool-hall':  NinjaPoolHallRouteShell,
  'torqueshed':       TorqueShedWorkspace,
  'faultlinelab':     FaultlineLabShell,
  'brandforgeos':     BrandForgeRouteShell,
  'snapproofos':      SnapProofShell,
  'church-ops':       ChurchReadinessShell,
  'consignment':      ConsignmentIntakeShell,
  'permit-warranty': nativeIndustryShell('permit-warranty'),
  'food-truck-ops': nativeIndustryShell('food-truck-ops'),
  'hoa-property-management': nativeIndustryShell('hoa-property-management'),
  'pet-service-manager': nativeIndustryShell('pet-service-manager'),
  'fieldnode':        FieldNodeShell,
};
const POLISHED_SHELL_NAMES: Record<string, string> = {
  techdeck: 'TechDeck', pulsedesk: 'PulseDesk', tradeflowkit: 'TradeFlowKit',
  'studyforge-ai': 'StudyForge AI', 'ninja-launch-kit': 'Deploy Ops',
  'callcommand-ai': 'CallCommand AI', ninjamation: 'Script Ops', outcall: 'OutCall',
  'ninja-pool-hall': 'Operator Pool Hall', torqueshed: 'TorqueShed', faultlinelab: 'FaultlineLab',
  brandforgeos: 'BrandForgeOS', snapproofos: 'SnapProofOS',
  fieldnode: 'FieldNode',
  'church-ops': 'Church Ops',
  consignment: 'Consignment',
  'permit-warranty': 'Permit & Warranty',
  'food-truck-ops': 'Food Truck Ops',
  'hoa-property-management': 'HOA & Small Property',
  'pet-service-manager': 'Pet Service Manager',
};

function InternalAppContent() {
  const params = useParams<{ slug: string }>();
  const slug = params?.slug;
  const { user, captureIdentity } = useAuth();
  const { activeTenant, loading: tenantLoading } = useTenant();
  const tenantId = activeTenant?.id ?? null;
  const scope = JSON.stringify([user?.id, tenantId, activeTenant?.role, slug]);
  const deepLinkTarget = useModuleDeepLinkTarget();
  const initialSectionId = deepLinkTarget.sectionId;
  const [mod, setMod] = useState<UserModuleSummary['module'] | null>(null);
  const [moduleAccessLevel, setModuleAccessLevel] = useState<ModuleAccessLevel>('none');
  const [loading, setLoading] = useState(true);
  const [confirmedScope, setConfirmedScope] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [availability, setAvailability] = useState<'coming_soon' | 'disabled' | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      // The tenant provider validates the active selection asynchronously.
      // Never fetch entitlement with a cached tenant header before that
      // validation settles, or mount the previous tenant's write controls.
      setMod(null);
      setModuleAccessLevel('none');
      setLoading(true);
      setConfirmedScope(null);
      setErr(null);
      setAvailability(null);
      if (!slug || !user || tenantLoading) return;
      if (!tenantId || getActiveTenantId() !== tenantId) {
        setLoading(false);
        setConfirmedScope(scope);
        if (tenantId) setErr('OperatorOS could not confirm the selected organization. Open My Apps and try again.');
        return;
      }
      const identityCurrent = captureIdentity(user);
      const current = () => alive && identityCurrent() && getActiveTenantId() === tenantId;
      try {
        // Task #66 round 3 fix: tenant-scoped entitlement check.
        // GET /v1/modules/:slug is gated by `requireTenantMember` and
        // returns `getModuleForUser(user.id, ctx.tenantId, slug)` -
        // i.e. the entitlement is evaluated for the *active* tenant
        // only, never the union of every tenant the user belongs to.
        // The active tenant is sourced from apiFetch's X-Tenant-Id
        // header (driven by users.current_tenant_id in AuthProvider).
        // hasAccess===false is treated as "not enabled for this
        // tenant" so we surface the same not-accessible card we used
        // to render when the slug was missing from the union list.
        // GET /v1/modules/:slug returns UserModuleSummary, with the
        // authoritative entitlement signal in `unlocked` and module
        // metadata nested under `.module`. The UI MUST NOT recompute
        // unlocked from any other field - server is source of truth.
        const summary = (await moduleApi.get(slug)) as UserModuleSummary | null;
        if (!current()) return;
        if (!summary || summary.unlocked !== true) {
          setMod(null);
          setAvailability(summary?.cta === 'coming_soon' || summary?.cta === 'disabled' ? summary.cta : null);
        } else {
          setMod(summary.module);
          setModuleAccessLevel(summary.module_access_level);
        }
      } catch (e) {
        const errObj = e as { status?: number; error?: string; code?: string; message?: string };
        // 403 / 404 from the tenant-scoped check both mean "not
        // entitled in the active tenant" - render the friendly
        // not-accessible card instead of a raw error toast.
        if (errObj?.status === 403 || errObj?.status === 404) {
          if (current()) { setMod(null); setErr(null); }
        } else {
          if (current()) setErr('OperatorOS could not confirm access to this tool. Your account and tool access have not changed. Try again in a moment.');
        }
      } finally {
        if (alive && identityCurrent()) {
          if (getActiveTenantId() !== tenantId) {
            setMod(null); setModuleAccessLevel('none');
            setErr('The selected organization changed. Open My Apps and try again.');
          }
          setConfirmedScope(scope); setLoading(false);
        }
      }
    })();
    return () => { alive = false; };
  }, [slug, user, captureIdentity, tenantLoading, tenantId, scope]);

  useEffect(() => {
    if (!initialSectionId || loading || tenantLoading || confirmedScope !== scope || !mod) return;

    let focusFrame: number | null = null;
    let stopWaitingTimer: number | null = null;
    let observer: MutationObserver | null = null;

    const revealTarget = () => {
      const target = document.getElementById(initialSectionId);
      if (!target) return false;

      observer?.disconnect();
      if (stopWaitingTimer !== null) window.clearTimeout(stopWaitingTimer);
      focusFrame = window.requestAnimationFrame(() => {
        target.scrollIntoView({ block: 'start' });
        target.focus({ preventScroll: true });
      });
      return true;
    };

    // The selected shell can briefly render its tenant-loading state. Observe
    // that bounded transition so a valid deep link still reaches its native
    // workflow once the stable section is mounted.
    if (!revealTarget()) {
      observer = new MutationObserver(() => {
        revealTarget();
      });
      observer.observe(document.body, { childList: true, subtree: true });
      stopWaitingTimer = window.setTimeout(() => observer?.disconnect(), 5_000);
    }

    return () => {
      observer?.disconnect();
      if (focusFrame !== null) window.cancelAnimationFrame(focusFrame);
      if (stopWaitingTimer !== null) window.clearTimeout(stopWaitingTimer);
    };
  }, [initialSectionId, loading, tenantLoading, confirmedScope, scope, mod]);

  if (!slug) return null;

  if (loading || tenantLoading || confirmedScope !== scope) {
    return (
      <div style={{ padding: space.xxl, color: semantic.textMuted }} data-testid="app-shell-loading">
        Checking tool access…
      </div>
    );
  }

  const tenantHeaderMismatch = tenantId !== null && getActiveTenantId() !== tenantId;
  if (err || !mod || tenantHeaderMismatch) {
    return (
      <div style={{ padding: space.xxl, maxWidth: 720, margin: '0 auto' }}>
        <BackLink />
        {!err && !tenantHeaderMismatch && availability === null && <TrialConversionNotice inset testId="module-access-trial-notice" />}
        <div
          data-testid="app-shell-not-accessible"
          style={{
            ...cardStyle,
            borderColor: semantic.accentDanger,
            background: `${semantic.accentDanger}15`,
            display: 'flex', alignItems: 'center', gap: space.md,
          }}
        >
          <AlertTriangle size={18} color={semantic.accentDanger} />
          <div>
            <h1 style={{ color: semantic.accentDanger, fontWeight: 600, fontSize: fontSize.lg, margin: 0 }}>
              {err || tenantHeaderMismatch
                ? 'This tool could not be opened'
                : availability === 'coming_soon'
                  ? `${POLISHED_SHELL_NAMES[slug] ?? 'This tool'} is not available yet`
                : availability === 'disabled'
                  ? `${POLISHED_SHELL_NAMES[slug] ?? 'This tool'} is currently disabled`
                : POLISHED_SHELL_NAMES[slug]
                  ? `${POLISHED_SHELL_NAMES[slug]} is not available for this organization`
                  : 'This tool is not available for this organization'}
            </h1>
            <div style={{ color: semantic.textMuted, fontSize: fontSize.sm, marginTop: 4 }}>
              {err ?? (tenantHeaderMismatch ? 'The selected organization changed. Open My Apps and try again.' : availability === 'coming_soon'
                ? 'This app has not launched yet. Organization administrators cannot enable it. Browse the available apps or open its guide for current information.'
                : availability === 'disabled'
                  ? 'This app is currently disabled. Ask your platform administrator about its availability, or browse the other apps.'
                  : 'Browse other tools or ask your organization administrator to add access. OperatorOS checks access again every time a tool opens.')}
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
              <Link href="/app?page=apps" style={{ minHeight: 40, display: 'inline-flex', alignItems: 'center', padding: '8px 13px', borderRadius: radius.sm, background: semantic.accent, color: '#fff', textDecoration: 'none', fontWeight: 700, fontSize: fontSize.sm }}>
                Browse other tools
              </Link>
              <a href={buildOperatorOSHelpUrl({ module: slug })} style={{ minHeight: 40, display: 'inline-flex', alignItems: 'center', padding: '8px 13px', borderRadius: radius.sm, border: `1px solid ${semantic.border}`, color: semantic.text, textDecoration: 'none', fontWeight: 700, fontSize: fontSize.sm }}>
                Open help guide
              </a>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const Shell = POLISHED_SHELLS[mod.slug];
  if (Shell) {
    const contextualMessaging = mod.slug === 'techdeck' || mod.slug === 'tradeflowkit';
    return (
      <div className="ops-module-experience">
        <OperatorOSEcosystemHeader moduleName={mod.name} moduleSlug={mod.slug} compactWorkspaceContext={isIndustryOperationsSlug(mod.slug)} hideMessenger={contextualMessaging} />
        <ModuleAccessProvider accessLevel={moduleAccessLevel}>
          {isIndustryOperationsSlug(mod.slug)
            ? <IndustryExperience slug={mod.slug} Legacy={Shell} baseUrl={mod.baseUrl ?? undefined} routePath={deepLinkTarget.routePath} />
            : <Shell baseUrl={mod.baseUrl ?? undefined} routePath={deepLinkTarget.routePath}
                contextualMessenger={contextualMessaging ? <TenantMessenger showLabelOnMobile /> : undefined} />}
        </ModuleAccessProvider>
      </div>
    );
  }

  // Fallback launcher for any future reserved module without a dedicated shell.
  const isExternal = mod.baseUrl && /^https?:\/\//i.test(mod.baseUrl);
  return (
    <div style={{ padding: space.xxl, maxWidth: 720, margin: '0 auto' }} data-testid={`app-shell-${mod.slug}`}>
      <BackLink />
      <TrialConversionNotice compact inset testId="module-trial-notice" />
      <div style={{ ...cardStyle }}>
        <h1 style={{ fontSize: 22, fontWeight: 700, margin: 0, color: '#fff' }}>{mod.name}</h1>
        {mod.description && (
          <p style={{ color: semantic.textMuted, margin: `${space.sm}px 0 0`, fontSize: fontSize.body }}>
            {mod.description}
          </p>
        )}
        <div style={{ marginTop: space.lg, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {isExternal ? (
            <ModuleLaunchLink
              href={mod.baseUrl!}
              data-testid={`link-launch-${mod.slug}`}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 8,
                padding: '10px 18px', borderRadius: radius.sm,
                background: semantic.accent, color: '#fff', textDecoration: 'none',
                fontWeight: 600, fontSize: fontSize.body,
              }}
            >
              Open {mod.name} <ExternalLink size={14} />
            </ModuleLaunchLink>
          ) : (
            <span
              data-testid={`text-no-baseurl-${mod.slug}`}
              style={{ color: semantic.textMuted, fontSize: fontSize.sm }}
            >
              This application is available to your organization but cannot be opened right now. Ask a platform administrator to review its launch settings.
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Auth gate for the per-module surface.
 *
 * Wrapping the route in AuthProvider + ToastProvider mirrors /app:
 * unauthenticated visitors see the inline LoginPage (which posts to
 * /v1/auth/login and updates AuthProvider state without leaving the
 * page), loading visitors see the branded loader, and signed-in users
 * land in the module shell. This closes the gap where direct hits to
 * /app/apps/:slug without a session would fall through to API 401s
 * instead of the standard sign-in experience.
 *
 * Server-side middleware (apps/web/src/middleware.ts) additionally
 * 307-redirects cookie-less requests to `/`, so anonymous traffic
 * never reaches this code in normal use - the gate below is the
 * defense-in-depth client-side equivalent.
 */
function InternalAppGate() {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <div
        style={{
          minHeight: '100vh',
          background: semantic.bg,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}
      >
        <OperatorLoader />
      </div>
    );
  }
  if (!user) return <LoginPage onSwitch={() => { /* no register flow from module route */ }} />;
  return (
    <TenantProvider>
      <InternalAppContent />
    </TenantProvider>
  );
}

export default function InternalAppPage() {
  return (
    <AuthProvider>
      <ToastProvider>
        <div className="operatoros-module-route-content">
          <InternalAppGate />
        </div>
        <ContactLink moduleMobileFooter />
      </ToastProvider>
    </AuthProvider>
  );
}

function BackLink() {
  return (
    <Link
      href={DEFAULT_OPERATOROS_NAVIGATION_URLS.appsUrl}
      data-testid="link-back-to-apps"
      style={{
        display: 'inline-flex', alignItems: 'center', gap: 6,
        color: semantic.textMuted, textDecoration: 'none',
        fontSize: fontSize.sm, marginBottom: space.md,
      }}
    >
      <ArrowLeft size={14} /> Back to My Apps
    </Link>
  );
}
