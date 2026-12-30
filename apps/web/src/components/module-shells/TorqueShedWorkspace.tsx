'use client';

import TorqueShedCreditReadinessNotice from './TorqueShedCreditReadinessNotice';
import CoreSuiteSection from './CoreSuiteSection';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import dynamic from 'next/dynamic';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  Activity,
  AlertTriangle,
  Bot,
  Car,
  CheckCircle2,
  ClipboardCheck,
  Coins,
  FileUp,
  Grid2X2,
  Plus,
  RefreshCw,
  ShieldCheck,
  LifeBuoy,
  UserRound,
  Wrench,
} from 'lucide-react';
import { ModuleApplicationShell } from '@/components/module-application-shell';
import { useAuth } from '@/components/AuthProvider';
import { useTenant } from '@/components/TenantProvider';
import { useModuleAccessLevel } from '@/components/ModuleAccessContext';
import {
  moduleShellApi,getActiveTenantId,
  type TorqueShedDashboard,
  type TorqueShedDiagnostic,
  type TorqueShedVehicle,
  type TorqueAssistResponse,
  type TorqueAssistResult,
  type TorqueAssistStatus,
  type TorqueTokenPurchaseStatus,
} from '@/lib/auth';
import { cardStyle, fontSize, radius, semantic, space } from '@/lib/design-tokens';
import { buildOperatorOSHelpUrl, DEFAULT_OPERATOROS_NAVIGATION_URLS } from '../../../../../packages/modules/navigation.js';
import TorqueShedOwnerProfile from './TorqueShedOwnerProfile';
import TorqueShedCodeObservation from './TorqueShedCodeObservation';
import TorqueShedMeasurementBay from './TorqueShedMeasurementBay';
import TorqueShedDiagnosticCloseout from './TorqueShedDiagnosticCloseout';
import TorqueShedDiagnosticServicePlan from './TorqueShedDiagnosticServicePlan';
import TorqueShedBuildWorkbench from './TorqueShedBuildWorkbench';
import TorqueShedFeatureGarage from './TorqueShedFeatureGarage';
import TorqueShedGarageSpread from './TorqueShedGarageSpread';
import TorqueShedVehicleLedger from './TorqueShedVehicleLedger';
import TorqueShedNativeAuthorizePanel from './TorqueShedNativeAuthorizePanel';
import { GARAGE_COVERS, GARAGE_STYLES, DEFAULT_GARAGE_APPEARANCE, garageAppearanceScope, readGarageAppearance, saveGarageAppearance, type GarageAppearance } from './torqueshed-profile-appearance';
import OutcomeWorkflowAction from './OutcomeWorkflowAction';
import { newPurchaseIntent, readPurchaseIntent, matchesPurchaseQuote, exactCheckoutPurchase, exactPurchaseStatus, type TorquePurchaseIntent } from './torqueshed-exact-purchase';
import {
  TORQUESHED_NAVIGATION,
  TORQUESHED_THEME,
  resolveTorqueShedRoute,
} from './TorqueShedRoute.contract';
import {
  formatTorqueShedError,
  translateTorqueShedError,
  type TorqueErrorPresentation,
} from '@/lib/torque-error-translator';

const routeLoading = () => <div role="status" style={{ ...cardStyle, color: semantic.textMuted }}>Loading this TorqueShed route…</div>;
const TorqueShedMarketplacePanel = dynamic(() => import('./TorqueShedSocialPanels').then(module => module.TorqueShedMarketplacePanel), { loading: routeLoading });
const TorqueShedCommunityPanel = dynamic(() => import('./TorqueShedSocialPanels').then(module => module.TorqueShedCommunityPanel), { loading: routeLoading });
const TorqueShedJournalPanel = dynamic(() => import('./TorqueShedRestorationPanels').then(module => module.TorqueShedJournalPanel), { loading: routeLoading });
const TorqueShedLiveBayPanel = dynamic(() => import('./TorqueShedRestorationPanels').then(module => module.TorqueShedLiveBayPanel), { loading: routeLoading });
const TorqueShedUtilityPanel = dynamic(() => import('./TorqueShedRestorationPanels').then(module => module.TorqueShedUtilityPanel), { loading: routeLoading });

function number(value: FormDataEntryValue | null): number | undefined {
  if (value === null || String(value).trim() === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

let keySequence = 0;
function key(prefix: string): string {
  keySequence += 1;
  return `torqueshed:${prefix}:${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${keySequence}`}`;
}

function money(value: unknown): string {
  const minor = Number(value ?? 0);
  return Number.isFinite(minor)
    ? new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(minor / 100)
    : '$0.00';
}

function purchaseMessage(status: TorqueTokenPurchaseStatus): string {
  if (status.state === 'credited' && status.credited) return 'Credits added';
  if (status.state === 'paid_pending_credit') return 'Payment received; credits are being applied';
  if (['creating_checkout', 'checkout_open', 'payment_pending'].includes(status.state)) return 'Verifying payment';
  if (status.state === 'cancelled') return 'Checkout cancelled; no credits were added';
  if (status.state === 'expired') return 'Checkout expired; no credits were added';
  if (status.state === 'failed') return 'Payment failed; no credits were added';
  if (status.state === 'refunded' && status.settlementPolicy.state === 'refund_review') {
    return `Payment refunded; available credits were reversed and ${status.settlementPolicy.units.toLocaleString()} spent units require administrator review`;
  }
  if (status.state === 'refunded') return 'Payment refunded; purchased credits were reversed under policy';
  if (status.settlementPolicy.state === 'dispute_lost') {
    return `Payment dispute lost; ${status.settlementPolicy.units.toLocaleString()} spent units require administrator review`;
  }
  return 'Payment disputed; purchased credits are frozen';
}

const input: React.CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  border: `1px solid ${semantic.border}`,
  borderRadius: radius.sm,
  background: semantic.bg,
  color: semantic.text,
  padding: '10px 11px',
  fontSize: fontSize.body,
};
const label: React.CSSProperties = {
  display: 'grid',
  gap: 5,
  color: semantic.textMuted,
  fontSize: fontSize.sm,
};
const button: React.CSSProperties = {
  minHeight: 44,
  border: 0,
  borderRadius: radius.sm,
  background: '#f59e0b',
  color: '#18130a',
  padding: '10px 14px',
  fontWeight: 800,
  cursor: 'pointer',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 7,
};

export default function TorqueShedWorkspace({ routePath }: { baseUrl?: string; routePath?: string } = {}) {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user } = useAuth();
  const { activeTenant, activeRole } = useTenant();
  const creditScope = JSON.stringify([user?.id, activeTenant?.id ?? user?.currentTenantId]);
  const profileScope = garageAppearanceScope(user?.id, activeTenant?.id ?? user?.currentTenantId);
  const moduleAccessLevel = useModuleAccessLevel();
  const platformAdmin = user?.platformRole === 'super_admin';
  const canWriteModule = platformAdmin || (activeRole !== 'viewer' && (moduleAccessLevel
    ? moduleAccessLevel === 'user' || moduleAccessLevel === 'manager'
    : Boolean(activeRole)));
  const canManageModule = canWriteModule && (platformAdmin || activeRole === 'owner' || activeRole === 'admin' || moduleAccessLevel === 'manager');
  const route = resolveTorqueShedRoute(routePath || pathname);
  const sourceRouted = pathname.startsWith('/app/') || pathname.startsWith('/modules/');
  const hrefFor = useCallback((path: string) => sourceRouted ? `/modules/torqueshed${path === '/' ? '/dashboard' : path}` : path, [sourceRouted]);
  const navigation = useMemo(() => TORQUESHED_NAVIGATION.map(group => ({
    ...group,
    items: group.items.map(item => ({ ...item, canonicalPath: hrefFor(item.canonicalPath) })),
  })), [hrefFor]);
  const [dashboard, setDashboard] = useState<TorqueShedDashboard | null>(null);
  const [dashboardScope,setDashboardScope]=useState('');
  const [vehicles, setVehicles] = useState<TorqueShedVehicle[]>([]);
  const [vehicleListKey,setVehicleListKey]=useState('');
  const [builds, setBuilds] = useState<Array<Record<string, any>>>([]);
  const [diagnostics, setDiagnostics] = useState<TorqueShedDiagnostic[]>([]);
  const [diagnosticsScope, setDiagnosticsScope] = useState('');
  const [reminders, setReminders] = useState<Array<Record<string, any>>>([]);
  const [templates, setTemplates] = useState<Array<Record<string, any>>>([]);
  const [vendors, setVendors] = useState<Array<Record<string, any>>>([]);
  const [vehicleDetail, setVehicleDetail] = useState<Record<string, any> | null>(null);
  const [diagnosticDetail, setDiagnosticDetail] = useState<Record<string, any> | null>(null);
  const [search, setSearch] = useState(() => searchParams.get('q') ?? '');
  const vehicleQueryKey=JSON.stringify([creditScope,search.trim()]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const loadVersion = useRef(0);

  const load = useCallback(async () => {
    const version = ++loadVersion.current;
    setLoading(true);
    setVehicleListKey('');
    setDashboardScope('');
    setError('');
    const query = new URLSearchParams({ limit: '100' });
    if (search.trim()) query.set('search', search.trim());
    const failures: string[] = [];
    const task = async <T,>(label: string, request: Promise<T>, apply: (value: T) => void) => {
      try {
        const value = await request;
        if (version === loadVersion.current) apply(value);
      } catch (next) { failures.push(`${label}: ${formatTorqueShedError(next)}`); }
    };
    const tasks: Array<Promise<void>> = [];
    const needsVehicles = ['dashboard', 'garage', 'service', 'diagnostics', 'builds', 'live', 'credits'].includes(route.area);
    const needsBuilds = ['dashboard', 'builds', 'journal', 'live'].includes(route.area);
    const needsDiagnostics = ['dashboard', 'diagnostics', 'live', 'credits'].includes(route.area) || route.kind === 'exports';
    if (route.area === 'dashboard') tasks.push(task('Overview', moduleShellApi.torqueshed.dashboard(), value=>{setDashboard(value);setDashboardScope(creditScope);}));
    if (needsVehicles) tasks.push(task('Vehicles', moduleShellApi.torqueshed.listVehicles(query.toString()), value => {setVehicles(value.vehicles);setVehicleListKey(vehicleQueryKey);}));
    if (needsBuilds) tasks.push(task('Builds', moduleShellApi.torqueshed.listBuilds(), value => setBuilds(value.builds)));
    if (needsDiagnostics) tasks.push(task('Diagnostics', moduleShellApi.torqueshed.listDiagnostics('limit=100'), value => { setDiagnostics(value.diagnostics); setDiagnosticsScope(creditScope); }));
    if (route.area === 'service' || route.area === 'dashboard') tasks.push(task('Reminders', moduleShellApi.torqueshed.listReminders(), value => setReminders(value.reminders)));
    if (route.area === 'templates') {
      tasks.push(task('Templates', moduleShellApi.torqueshed.listTemplates(), value => setTemplates(value.templates)));
      tasks.push(task('Vendors', moduleShellApi.torqueshed.listVendors(), value => setVendors(value.vendors)));
    } else if (route.area === 'service') {
      tasks.push(task('Vendors', moduleShellApi.torqueshed.listVendors(), value => setVendors(value.vendors)));
    }
    await Promise.allSettled(tasks);
    if (version !== loadVersion.current) return;
    if (failures.length) setError(failures.join(' '));
    setLoading(false);
  }, [creditScope, route.area, search, vehicleQueryKey]);

  const openVehicle = useCallback(async (id: string) => {
    setBusy('vehicle-detail');
    setError('');
    try {
      setVehicleDetail(await moduleShellApi.torqueshed.getVehicle(id));
    } catch (next) {
      setError(formatTorqueShedError(next));
    } finally {
      setBusy('');
    }
  }, []);

  const openDiagnostic = useCallback(async (id: string) => {
    setBusy('diagnostic-detail');
    setError('');
    try {
      setDiagnosticDetail(await moduleShellApi.torqueshed.getDiagnostic(id));
    } catch (next) {
      setError(formatTorqueShedError(next));
    } finally {
      setBusy('');
    }
  }, []);

  useEffect(() => {
    void load();
    return () => { loadVersion.current++; };
  }, [load]);

  useEffect(() => {
    let manifest = document.querySelector<HTMLLinkElement>('link[data-torqueshed-manifest]');
    if (!manifest) {
      manifest = document.createElement('link');
      manifest.rel = 'manifest';
      manifest.href = '/torqueshed.webmanifest';
      manifest.dataset.torqueshedManifest = 'true';
      document.head.appendChild(manifest);
    }
    if ('serviceWorker' in navigator) {
      void navigator.serviceWorker.register('/torqueshed-sw.js', { scope: '/modules/torqueshed/' });
    }
    return () => manifest?.remove();
  }, []);
  useEffect(() => {
    setVehicleDetail(null);
    setDiagnosticDetail(null);
    if ((route.kind === 'diagnostic-detail' || route.kind === 'diagnostic-assist') && route.recordId) void openDiagnostic(route.recordId);
  }, [openDiagnostic, openVehicle, route.kind, route.recordId]);

  async function mutate(
    name: string,
    operation: () => Promise<unknown>,
    form?: HTMLFormElement,
    refresh?: () => Promise<void>,
  ) {
    if (!canWriteModule) {
      setError('Your TorqueShed access is read-only. Ask an organization administrator for edit access.');
      return;
    }
    setBusy(name);
    setError('');
    setNotice('');
    try {
      await operation();
      form?.reset();
      setNotice(`${name} saved.`);
      await load();
      if (refresh) await refresh();
    } catch (next) {
      setError(formatTorqueShedError(next));
    } finally {
      setBusy('');
    }
  }

  const selectedVehicleId = vehicleDetail?.vehicle?.id ?? vehicles[0]?.id ?? '';
  const vehicleOptions = useMemo(
    () =>
      vehicles.map((vehicle) => ({
        id: vehicle.id,
        name: `${vehicle.nickname ? `${vehicle.nickname} — ` : ''}${vehicle.year} ${vehicle.make} ${vehicle.model}`,
      })),
    [vehicles],
  );

  function vehicleForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canWriteModule) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    void mutate(
      'Vehicle',
      () =>
        moduleShellApi.torqueshed.createVehicle({
          nickname: data.get('nickname'),
          year: number(data.get('year')),
          make: data.get('make'),
          model: data.get('model'),
          trim: data.get('trim'),
          engine: data.get('engine'),
          transmission: data.get('transmission'),
          drivetrain: data.get('drivetrain'),
          currentMileage: number(data.get('mileage')),
          vin: data.get('vin'),
          visibility: data.get('visibility'),
        }),
      form,
    );
  }

  function serviceForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canWriteModule) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const vehicleId = String(data.get('vehicleId'));
    void mutate(
      'Service record',
      () =>
        moduleShellApi.torqueshed.addServiceRecord(
          vehicleId,
          {
            kind: data.get('kind'),
            title: data.get('title'),
            description: data.get('description'),
            mileage: number(data.get('mileage')),
            laborMinutes: number(data.get('laborMinutes')),
            laborCostMinor: number(data.get('laborCostMinor')),
            partsCostMinor: number(data.get('partsCostMinor')),
            vendorId: data.get('vendorId') || undefined,
            occurredAt: new Date().toISOString(),
            status: 'completed',
          },
          key('service'),
        ),
      form,
      vehicleDetail?.vehicle?.id === vehicleId ? () => openVehicle(vehicleId) : undefined,
    );
  }

  // A dossier link pins one exact native vehicle. Never fall back to the first vehicle when the pin is unavailable.
  const diagnosticVehiclePin = route.kind === 'diagnostic-new' ? searchParams.get('vehicle') : null;
  const [pinnedVehicle,setPinnedVehicle] = useState<{scope:string;vehicle:TorqueShedVehicle}|null>(null);
  const pinScope = JSON.stringify([creditScope,diagnosticVehiclePin]);
  useEffect(()=>{let alive=true;setPinnedVehicle(null);if(diagnosticVehiclePin&&canWriteModule){void moduleShellApi.torqueshed.getVehicle(diagnosticVehiclePin).then(result=>{const vehicle=result.vehicle as TorqueShedVehicle;if(alive&&vehicle?.id===diagnosticVehiclePin&&(vehicle.ownerUserId===user?.id||canManageModule))setPinnedVehicle({scope:pinScope,vehicle});}).catch(()=>{});}return()=>{alive=false;};},[pinScope,diagnosticVehiclePin,canWriteModule,canManageModule,user?.id]);
  const currentDiagnosticPinScope=useRef(pinScope);currentDiagnosticPinScope.current=pinScope;
  const exactDiagnosticVehicle = pinnedVehicle?.scope===pinScope?pinnedVehicle.vehicle:null;
  function diagnosticForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canWriteModule || busy==='Diagnostic session') return;
    const form = event.currentTarget;
    const data = new FormData(form);
    if(diagnosticVehiclePin && (exactDiagnosticVehicle?.id!==diagnosticVehiclePin||data.get('vehicleId')!==diagnosticVehiclePin)) return;
    void mutate(
      'Diagnostic session',
      async () => {
        const created = await moduleShellApi.torqueshed.createDiagnostic({
          vehicleId: data.get('vehicleId'),
          title: data.get('title'),
          customerConcern: data.get('customerConcern'),
          symptoms: data.get('symptoms'),
          visibility: data.get('visibility'),
        });
        if(created.vehicleId!==data.get('vehicleId')||!created.id) throw Error('Created session could not be confirmed. Check saved diagnostics before retrying.');
        if(diagnosticVehiclePin && currentDiagnosticPinScope.current===pinScope)router.push(hrefFor(`/diagnostics/${encodeURIComponent(created.id)}`));
      },
      form,
    );
  }

  if (route.kind === 'native-auth') return <TorqueShedNativeAuthorizePanel canWrite={canWriteModule} />;

  const pageAction = route.kind === 'vehicle-new' ? null
    : route.area === 'garage' && canWriteModule ? (
      <Link href={hrefFor('/garage/vehicles/new')} style={{ ...button, textDecoration: 'none' }}><Plus size={16} /> Add vehicle</Link>
    ) : route.kind === 'diagnostic-assist' ? (
      <Link href={hrefFor(`/diagnostics/${route.recordId}`)} style={{ ...button, textDecoration: 'none' }}><ClipboardCheck size={16} /> Diagnostic record</Link>
    ) : route.kind === 'diagnostic-detail' ? (
      <Link href={hrefFor(`/diagnostics/${route.recordId}/assist`)} style={{ ...button, textDecoration: 'none' }}><Bot size={16} /> Open Torque Assist</Link>
    ) : route.area === 'diagnostics' && canWriteModule ? (
      <Link href={hrefFor('/diagnostics/new')} style={{ ...button, textDecoration: 'none' }}><Plus size={16} /> New diagnostic</Link>
    ) : null;

  // Keep one real next action on the overview, including populated and read-only garages.
  // Do not infer an empty garage while records are still loading or partially unavailable.
  const currentDashboard=!loading&&!error&&dashboardScope===creditScope?dashboard:null;
  const needsVehicle = canWriteModule && !loading && !error && vehicles.length === 0;
  const needsDiagnostic = canWriteModule && !loading && !error && vehicles.length > 0 && diagnostics.length === 0;
  const garageAction = needsVehicle
    ? { title: 'Start with the vehicle', description: 'Add its year, make, and model once to connect service history, reminders, and diagnostics.', href: '/garage/vehicles/new', label: 'Add vehicle', Icon: Plus }
    : needsDiagnostic
      ? { title: 'Ready to diagnose a concern?', description: 'Record the concern, codes, tests, evidence, and final fix.', href: '/diagnostics/new', label: 'Start diagnostic', Icon: Activity }
      : { title: 'Back to the garage', description: 'Open your vehicles to review service history, builds, reminders, and diagnostics.', href: '/garage', label: 'Open garage', Icon: Car };

  return (
    <ModuleApplicationShell
      moduleId="torqueshed"
      moduleName="TorqueShed"
      theme={TORQUESHED_THEME}
      currentPath={hrefFor(route.canonicalPath)}
      navigation={navigation}
      brand={(
        <Link href={hrefFor('/')} style={{ display: 'flex', alignItems: 'center', gap: 10, color: '#f8fafc', textDecoration: 'none', fontWeight: 900 }}>
          <Image src="/app-brand/torqueshed-mark.svg" alt="" width={38} height={38} unoptimized style={{flexShrink:0}} />
          <span>TorqueShed</span>
        </Link>
      )}
      organization={{ label: 'Organization', value: activeTenant?.name ?? (user?.currentTenantId ? 'Selected organization' : 'No organization selected'), testId: 'torqueshed-organization-context' }}
      accessContext={{ label: 'Access', value: platformAdmin ? 'Platform administrator' : !canWriteModule ? 'Read-only access' : activeRole === 'owner' ? 'Organization owner' : activeRole === 'admin' ? 'Organization administrator' : moduleAccessLevel === 'manager' ? 'TorqueShed manager' : 'Garage member', testId: 'torqueshed-access-context' }}
      utilityActions={[
        { label: 'My Apps', href: DEFAULT_OPERATOROS_NAVIGATION_URLS.appsUrl, icon: Grid2X2, testId: 'torqueshed-my-apps' },
        { label: 'Profile', href: hrefFor('/profile'), icon: UserRound, testId: 'torqueshed-profile' },
        { label: 'Help', href: buildOperatorOSHelpUrl({ module: 'torqueshed', page: route.canonicalPath }), icon: LifeBuoy, testId: 'torqueshed-help' },
      ]}
      topActions={route.area === 'credits' ? undefined : <TorqueCreditBalanceChip key={creditScope} href={hrefFor('/billing/credits')} />}
      page={{ eyebrow: route.eyebrow, title: route.title, subtitle: route.subtitle, actions: pageAction, detailLabel: route.recordId }}
      primaryContent={route.area === 'dashboard' && (
        <article className="ts28-garage-action" data-testid="torqueshed-garage-action" aria-labelledby="torqueshed-garage-action-title">
          <div className="ts28-garage-action-copy">
            <span className="ts28-kicker">From the workbench</span>
            <h2 id="torqueshed-garage-action-title">{garageAction.title}</h2>
            <p>{garageAction.description}</p>
            <Link href={hrefFor(garageAction.href)} style={{ ...button, textDecoration: 'none' }}>
              <garageAction.Icon size={16} aria-hidden="true" />
              {garageAction.label}
            </Link>
          </div>
          <div className="ts28-garage-action-art" aria-hidden="true">
            <Image src="/app-brand/torqueshed-garage-detail-hero.webp" alt="" width={736} height={414} unoptimized priority />
          </div>
        </article>
      )}
      pageHeaderTestId="torqueshed-route-header"
      onRetry={() => void load()}
      mobileNavigation="drawer"
      testId="torqueshed-module-shell"
      dataAttributes={{ 'data-torqueshed-route': route.kind }}
    >
      <style>{`
        [data-testid="torqueshed-module-shell"] { box-sizing:border-box; width:100%; min-width:0; }
        [data-testid="torqueshed-module-shell"] *,[data-testid="torqueshed-module-shell"] *:before,[data-testid="torqueshed-module-shell"] *:after { box-sizing:border-box; min-width:0; }
        [data-testid="torqueshed-module-shell"]:before { content:""; position:fixed; inset:0; pointer-events:none; z-index:-1; background:radial-gradient(circle at 80% 5%,rgba(245,158,11,.10),transparent 28rem),repeating-linear-gradient(110deg,transparent 0 74px,rgba(255,255,255,.012) 75px 76px); }
        [data-testid="torqueshed-module-shell"] h2,[data-testid="torqueshed-module-shell"] h3,[data-testid="torqueshed-module-shell"] h4 { letter-spacing:-.02em; color:#f8fafc; }
        .ts28-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:18px; }
        .ts28-live { display:grid; grid-template-columns:minmax(280px,.65fr) minmax(0,1.35fr); gap:18px; min-height:680px; }
        .ts28-hero { display:flex; align-items:center; justify-content:space-between; gap:24px; overflow:hidden; position:relative; border-color:#8a5b16 !important; background:linear-gradient(118deg,#2a1d0b,#151719 55%,#111315) !important; }
        .ts28-hero:after { content:""; width:260px; height:260px; position:absolute; right:-120px; border:34px solid rgba(245,158,11,.08); border-radius:50%; }
        .ts28-hero h2 { margin:4px 0; font-size:clamp(24px,4vw,42px); text-transform:uppercase; font-style:italic; }
        .ts28-hero p,.ts28-muted { color:#a8a29e; line-height:1.55; margin:4px 0; }
        .ts28-garage-action { display:grid;grid-template-columns:minmax(0,1fr) minmax(100px,32%);background:#141719;border:1px solid #8a5b16;border-radius:12px;overflow:hidden;min-width:0;margin-bottom:14px; }
        .ts28-garage-action-copy { min-width:0;padding:16px 18px;overflow-wrap:anywhere; }
        .ts28-garage-action-copy h2 { margin:5px 0;font-size:clamp(18px,2.1vw,26px);font-weight:900;font-style:italic;letter-spacing:-.025em; }
        .ts28-garage-action-copy p { margin:0 0 12px;color:#d6d3d1;font-size:13px;line-height:1.4;max-width:49ch; }
        .ts28-garage-action-copy a:focus-visible { outline:3px solid #fcd34d;outline-offset:3px; }
        .ts28-garage-action-art { position:relative;min-width:0;overflow:hidden;border-left:1px solid #8a5b16; }
        .ts28-garage-action-art img { position:absolute;inset:0;width:100%;height:100%;object-fit:cover;object-position:65% center; }
        @media (max-width:560px) { .ts28-garage-action { grid-template-columns:minmax(0,1fr) minmax(72px,24%); } .ts28-garage-action-copy { padding:12px; } .ts28-garage-action-copy p { font-size:12px; } .ts28-garage-action-art img { object-position:68% center; } }
        .ts28-editorial-cards {display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,155px),1fr));gap:10px;min-width:0}
        .ts28-editorial-card {display:grid;gap:7px;align-content:start;min-width:0;padding:14px;color:#f5f5f4;background:linear-gradient(145deg,#1e2125,#151413);border:1px solid #64513a;border-top:3px solid #f59e0b;border-radius:9px;overflow-wrap:anywhere}
        .ts28-editorial-card strong {font-size:clamp(20px,3vw,28px);line-height:1.15;color:#fbbf24;font-variant-numeric:tabular-nums}
        .ts28-editorial-card a {color:#fcd34d;min-height:44px;display:inline-flex;align-items:center;text-decoration:underline;text-underline-offset:3px;font-weight:750}
        .ts28-editorial-card a:focus-visible {outline:3px solid #fcd34d;outline-offset:2px}
        .ts28-kicker { color:#fbbf24; text-transform:uppercase; letter-spacing:.16em; font-size:11px; font-weight:900; }
        .ts28-form { display:grid; gap:12px; margin-top:16px; }
        .ts28-form h3,.ts28-live-title,.ts28-chat>header { display:flex; align-items:center; justify-content:space-between; gap:8px; margin:0; }
        .ts28-form h3 { justify-content:flex-start; }
        .ts28-two,.ts28-three { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:10px; }
        .ts28-three { grid-template-columns:repeat(3,minmax(0,1fr)); }
        .ts28-stats { display:grid; grid-template-columns:repeat(3,1fr); gap:8px; margin:14px 0; }
        .ts28-stats b { background:#0b0d0f; border:1px solid #332b21; border-radius:10px; padding:10px; color:#fbbf24; }
        .ts28-stats small { display:block; color:#a8a29e; font-weight:600; margin-top:3px; }
        .ts28-list,.ts28-bays { display:grid; gap:8px; margin-top:14px; }
        .ts28-row { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:11px; background:#0b0d0f; border:1px solid #29241d; border-radius:10px; }
        .ts28-row>div { display:grid; gap:4px; min-width:0; } .ts28-row small { color:#8e8880; overflow:hidden; text-overflow:ellipsis; } .ts28-row span { color:#fbbf24; font-size:12px; text-transform:uppercase; }
        .ts28-timeline { display:grid; gap:0; }.ts28-event { display:grid; grid-template-columns:26px 1fr; gap:10px; }.ts28-event i { width:10px;height:10px;border-radius:50%;background:#f59e0b;margin:7px auto;box-shadow:0 0 0 5px rgba(245,158,11,.12);position:relative;}.ts28-event i:after{content:"";width:1px;background:#554020;position:absolute;top:15px;bottom:-120px;left:5px}.ts28-event h4,.ts28-event p{margin:3px 0}.ts28-event span{color:#fbbf24;text-transform:uppercase;font-size:10px;font-weight:900;letter-spacing:.1em}.ts28-event small{color:#78716c}.ts28-event>div{padding-bottom:20px}
        .ts28-alert { grid-column:1/-1; padding:12px; border:1px solid #7f1d1d; color:#fecaca; background:#450a0a55; border-radius:10px; }
        .ts28-privacy { display:flex; align-items:flex-start; gap:10px; margin-bottom:18px; padding:13px 15px; border:1px solid #383b3e; border-radius:10px; background:#15181b; color:#c1c7cf; font-size:13px; line-height:1.6; }
        .ts28-privacy>svg { flex:0 0 18px; margin-top:1px; color:#fbbf24; }
        .ts28-privacy strong { color:#f8fafc; font-weight:650; }
        .ts28-bays button { text-align:left;display:grid;gap:3px;padding:11px;border-radius:10px;border:1px solid #30291f;background:#0c0e10;color:#e7e5e4;cursor:pointer }.ts28-bays button.active{border-color:#f59e0b;background:#f59e0b10}.ts28-bays span{color:#78716c;font-size:11px}
        .ts28-chat { display:grid;grid-template-rows:auto 1fr auto auto;gap:12px;min-height:620px }.ts28-chat header small{color:#78716c}.ts28-messages{overflow:auto;display:flex;flex-direction:column;gap:10px;padding:12px;background:#08090a;border-radius:12px;border:1px solid #29241d;max-height:500px}.ts28-message{max-width:82%;padding:10px 12px;border:1px solid #3b3226;border-radius:4px 14px 14px 14px;background:#17191c}.ts28-message>div{display:flex;justify-content:space-between;gap:20px}.ts28-message b{color:#fbbf24}.ts28-message time{font-size:10px;color:#78716c}.ts28-message p{margin:5px 0;white-space:pre-wrap}.ts28-send{display:grid;grid-template-columns:1fr auto;gap:8px}.ts28-safe{display:flex;gap:7px;align-items:center;color:#78716c;font-size:11px;margin:0}.ts28-pulse{animation:ts28-pulse 1.5s infinite}@keyframes ts28-pulse{50%{filter:drop-shadow(0 0 7px #22c55e)}}
        .ts28-report{display:grid;gap:5px;margin-top:12px;padding:12px;background:#0b0d0f;border-radius:10px;border:1px solid #30291f}.ts28-report p{margin:0;color:#a8a29e}.ts28-report small{color:#fbbf24}.ts28-report output{overflow-wrap:anywhere;color:#86efac;margin-top:8px}.ts28-check{display:flex;align-items:center;gap:8px;color:#d6d3d1}.ts28-actions{display:flex;gap:8px;flex-wrap:wrap}.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)}
        @media (prefers-reduced-motion:reduce){.ts28-pulse{animation:none}}
        @media (max-width: 900px) { .ts28-grid,.ts28-live { grid-template-columns:minmax(0,1fr); }.ts28-live{min-height:0}.ts28-chat{min-height:560px} }
        @media (max-width: 760px) { [data-testid="torqueshed-builds"], [data-testid="torqueshed-diagnostics"] { grid-template-columns: minmax(0, 1fr) !important; } .ts28-three{grid-template-columns:minmax(0,1fr)} }
        @media (max-width: 560px) { [data-testid="torqueshed-garage"] form > div, [data-testid="torqueshed-service"] form > div,.ts28-two { grid-template-columns: minmax(0, 1fr) !important; }.ts28-send{grid-template-columns:1fr}.ts28-send button{width:100%}.ts28-message{max-width:96%}.ts28-stats{grid-template-columns:1fr}.ts28-hero svg{display:none} }
      `}</style>
      {loading && (
        <div role="status" aria-live="polite" aria-busy="true" style={{ ...cardStyle, display: 'flex', alignItems: 'center', gap: space.sm, color: semantic.textMuted }}>
          <RefreshCw size={16} aria-hidden="true" /> Loading workshop records…
        </div>
      )}
      {error && (
        <div
          role="alert"
          style={{
            ...cardStyle,
            borderColor: semantic.accentDanger,
            color: semantic.accentDanger,
            display: 'flex',
            gap: 8,
            marginBottom: space.md,
          }}
        >
          <AlertTriangle size={18} />
          {error}
        </div>
      )}
      {notice && (
        <div
          role="status"
          style={{
            ...cardStyle,
            borderColor: '#16a34a77',
            color: '#22c55e',
            display: 'flex',
            gap: 8,
            marginBottom: space.md,
          }}
        >
          <CheckCircle2 size={18} />
          {notice}
        </div>
      )}
      <aside className="ts28-privacy" aria-label="Vehicle record privacy">
        <ShieldCheck size={18} aria-hidden="true" />
        <span>
          <strong>Private by default.</strong> VINs show only a masked suffix. Shared build pages exclude private notes, files, and maintenance costs.
        </span>
      </aside>

      {!canWriteModule && <div role="status" data-testid="torqueshed-read-only" style={{ ...cardStyle, borderColor: '#fbbf24', color: '#fde68a', marginBottom: space.lg }}>Read-only access: you can review garage records, diagnostics, service history, builds, marketplace listings, community discussions, and reports. Creating, changing, sharing, messaging, purchasing, and AI analysis actions are disabled.</div>}
      {route.area === 'marketplace' && <TorqueShedMarketplacePanel listingId={route.recordId} canWrite={canWriteModule} />}
      {route.area === 'community' && <TorqueShedCommunityPanel canWrite={canWriteModule} canManage={canManageModule} />}
      {route.area === 'journal' && <TorqueShedJournalPanel builds={builds} canWrite={canWriteModule} />}
      {route.area === 'live' && <TorqueShedLiveBayPanel vehicles={vehicles} builds={builds} diagnostics={diagnostics} initialBayId={route.recordId} canWrite={canWriteModule} />}
      {route.kind === 'profile' && <TorqueProfilePanel key={profileScope ?? 'unavailable'} preferenceScope={profileScope} userId={user?.id} tenantId={activeTenant?.id ?? user?.currentTenantId} canWrite={canWriteModule} vehicleHref={id=>hrefFor(`/garage/vehicles/${id}`)} email={user?.email ?? 'Signed-in OperatorOS user'} organization={activeTenant?.name ?? 'Current organization'} garageHref={hrefFor('/garage')} journalHref={hrefFor('/journal')} />}
      {route.area === 'tools' && route.kind !== 'profile' && <TorqueShedUtilityPanel diagnostics={diagnostics} routeKind={route.kind as 'activity' | 'search' | 'exports' | 'settings'} canWrite={canWriteModule} />}
      {route.area === 'credits' && <TorqueCreditsPanel key={creditScope} creditScope={creditScope} diagnostics={diagnosticsScope === creditScope ? diagnostics : []} canWrite={canWriteModule} platformAdmin={platformAdmin} hrefFor={hrefFor} />}

      {route.area === 'dashboard' && (
        <section data-testid="torqueshed-dashboard" style={{ display: 'grid', gap: space.lg }}>
          <CoreSuiteSection title="Garage totals" description="Verified vehicle history, diagnostic activity, reminders, and recorded costs.">
            <div className="ts28-editorial-cards" aria-label="Current workshop status">
              {([
                ['Vehicles',currentDashboard?.metrics.vehicles,'Garage directory','/garage',Car],
                ['Service records',currentDashboard?.metrics.serviceRecords,'Review service history','/service',Wrench],
                ['Builds',currentDashboard?.metrics.builds,'Open project workbench','/builds',ClipboardCheck],
                ['Diagnostics',currentDashboard?.metrics.diagnostics,'Review diagnostic sessions','/diagnostics',Activity],
                ['Due reminders',currentDashboard?.metrics.reminders,'Review maintenance schedule','/service',AlertTriangle],
                ['Recorded service cost',currentDashboard&&(typeof currentDashboard.metrics.serviceCostMinor==='number'||typeof currentDashboard.metrics.serviceCostMinor==='string'&&currentDashboard.metrics.serviceCostMinor.trim()!=='')&&Number.isFinite(Number(currentDashboard.metrics.serviceCostMinor))?money(currentDashboard.metrics.serviceCostMinor):undefined,'Review documented service costs','/service',Coins],
              ] as const).map(([name,value,action,path,Icon])=><article key={name} className="ts28-editorial-card">
                <Icon size={22} color="#fbbf24" aria-hidden="true"/><span className="ts28-kicker">{name}</span><strong>{value??(loading?'Checking…':'Unavailable')}</strong>
                <Link href={hrefFor(path)}>{action}</Link>
              </article>)}
            </div>
            <p className="ts28-muted">Recorded service cost reflects the returned workshop record totals, not a payment or a full project budget.</p>
          </CoreSuiteSection>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,290px),1fr))',
              gap: space.lg,
            }}
          >
            <article style={cardStyle}>
              <h2 style={{ marginTop: 0, color: semantic.text }}>Recent diagnostics</h2>{!currentDashboard&&<p style={{color:semantic.textMuted}}>Current diagnostic list is not verified.</p>}
              {currentDashboard&&diagnostics.slice(0, 5).map((row) => (
                <button
                  key={row.id}
                  onClick={() => void openDiagnostic(row.id)}
                  style={{
                    ...button,
                    width: '100%',
                    background: 'transparent',
                    color: semantic.text,
                    borderTop: `1px solid ${semantic.border}`,
                    justifyContent: 'space-between',
                  }}
                >
                  <span>{row.title}</span>
                  <span style={{ color: '#f59e0b' }}>{row.status}</span>
                </button>
              ))}
              {currentDashboard&&diagnostics.length === 0 && (
                <p style={{ color: semantic.textMuted }}>No diagnostic sessions yet. Open Diagnostics to review sessions or start one when you have permission and a vehicle.</p>
              )}
            </article>
            <article style={cardStyle}>
              <h2 style={{ marginTop: 0, color: semantic.text }}>Upcoming service</h2>{!currentDashboard&&<p style={{color:semantic.textMuted}}>Current service reminders are not verified.</p>}
              {currentDashboard&&reminders.slice(0, 5).map((row) => (
                <div
                  key={row.id}
                  style={{
                    padding: '9px 0',
                    borderTop: `1px solid ${semantic.border}`,
                    color: semantic.text,
                  }}
                >
                  {row.title}
                  <div style={{ fontSize: fontSize.sm, color: semantic.textMuted }}>
                    {row.dueMileage
                      ? `Due at ${Number(row.dueMileage).toLocaleString()} mi`
                      : row.dueAt
                        ? new Date(row.dueAt).toLocaleDateString()
                        : 'Scheduled'}
                  </div>
                </div>
              ))}
              {currentDashboard&&reminders.length === 0 && (
                <p style={{ color: semantic.textMuted }}>No service reminders are due. Add one from Service records when you know the next date or mileage.</p>
              )}
            </article>
          </div>
        </section>
      )}

      {route.area === 'garage' && (
        <section
          data-testid="torqueshed-garage"
          style={{
            display: 'grid',
            gridTemplateColumns: route.kind==='garage'?'minmax(0,1fr)':'repeat(auto-fit,minmax(min(100%,320px),1fr))',
            gap: space.lg,
            alignItems: 'start',
          }}
        >
          {route.kind === 'vehicle-new' && <div style={{ display: 'grid', gap: space.md }}>
            <form onSubmit={vehicleForm} style={{ ...cardStyle, display: 'grid', gap: space.sm }}>
              <h2 style={{ margin: 0, color: semantic.text }}>Add vehicle</h2>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(2,minmax(0,1fr))',
                  gap: space.sm,
                }}
              >
                <label style={label}>
                  Year
                  <input
                    name="year"
                    type="number"
                    min="1886"
                    max={new Date().getFullYear() + 2}
                    required
                    style={input}
                  />
                </label>
                <label style={label}>
                  Nickname
                  <input name="nickname" maxLength={100} style={input} />
                </label>
              </div>
              <label style={label}>
                Make
                <input name="make" required maxLength={100} style={input} />
              </label>
              <label style={label}>
                Model
                <input name="model" required maxLength={100} style={input} />
              </label>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(2,minmax(0,1fr))',
                  gap: space.sm,
                }}
              >
                <label style={label}>
                  Trim
                  <input name="trim" style={input} />
                </label>
                <label style={label}>
                  Mileage
                  <input name="mileage" type="number" min="0" style={input} />
                </label>
              </div>
              <label style={label}>
                Engine
                <input name="engine" style={input} />
              </label>
              <label style={label}>
                Transmission
                <input name="transmission" style={input} />
              </label>
              <label style={label}>
                Drivetrain
                <input name="drivetrain" style={input} />
              </label>
              <label style={label}>
                VIN (masked after save)
                <input name="vin" minLength={17} maxLength={17} autoComplete="off" style={input} />
              </label>
              <label style={label}>
                Visibility
                <select name="visibility" style={input}>
                  <option value="private">Private</option>
                  <option value="tenant">Team</option>
                  <option value="public_build">Public-build eligible</option>
                </select>
              </label>
              <button disabled={!canWriteModule || busy === 'Vehicle'} style={button}>
                <Plus size={16} />
                Save vehicle
              </button>
            </form>
          </div>}
          {route.kind !== 'vehicle-new' && <div style={{ display: 'grid', gap: space.md, minWidth: 0 }}>
            {route.kind === 'garage' && <TorqueShedGarageSpread key={profileScope??'unavailable'} rows={vehicleListKey===vehicleQueryKey?vehicles:[]} loading={loading} unavailable={!loading&&vehicleListKey!==vehicleQueryKey} scope={profileScope} userId={user?.id} search={search} onSearch={setSearch} vehicleHref={id=>hrefFor(`/garage/vehicles/${id}`)} profileHref={hrefFor('/profile')} createHref={hrefFor('/garage/vehicles/new')} canWrite={canWriteModule}/>}
            {route.kind==='vehicle-detail'&&route.recordId&&profileScope&&user?.id&&(activeTenant?.id??user.currentTenantId)&&<TorqueShedVehicleLedger key={profileScope+':'+route.recordId} vehicleId={route.recordId} tenantId={(activeTenant?.id??user.currentTenantId)!} userId={user.id} canWrite={canWriteModule} hrefFor={hrefFor}/>}

          </div>}
        </section>
      )}

      {route.area === 'service' && (
        <section
          data-testid="torqueshed-service"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit,minmax(310px,1fr))',
            gap: space.lg,
            alignItems: 'start',
          }}
        >
          <form onSubmit={serviceForm} style={{ ...cardStyle, display: 'grid', gap: space.sm }}>
            <h2 style={{ margin: 0, color: semantic.text }}>Record maintenance or repair</h2>
            <label style={label}>
              Vehicle
              <select name="vehicleId" required defaultValue={selectedVehicleId} style={input}>
                {vehicleOptions.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name}
                  </option>
                ))}
              </select>
            </label>
            <label style={label}>
              Record type
              <select name="kind" style={input}>
                <option value="maintenance">Maintenance</option>
                <option value="repair">Repair</option>
                <option value="inspection">Inspection</option>
                <option value="modification">Modification</option>
              </select>
            </label>
            <label style={label}>
              Title
              <input name="title" required maxLength={180} style={input} />
            </label>
            <label style={label}>
              Description
              <textarea name="description" rows={3} style={input} />
            </label>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(2,minmax(0,1fr))',
                gap: space.sm,
              }}
            >
              <label style={label}>
                Mileage
                <input name="mileage" type="number" min="0" style={input} />
              </label>
              <label style={label}>
                Labor minutes
                <input name="laborMinutes" type="number" min="0" style={input} />
              </label>
              <label style={label}>
                Labor cost (cents)
                <input name="laborCostMinor" type="number" min="0" style={input} />
              </label>
              <label style={label}>
                Parts cost (cents)
                <input name="partsCostMinor" type="number" min="0" style={input} />
              </label>
            </div>
            <label style={label}>
              Vendor
              <select name="vendorId" style={input}>
                <option value="">No vendor</option>
                {vendors.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name}
                  </option>
                ))}
              </select>
            </label>
            <button disabled={!canWriteModule || !vehicles.length || busy === 'Service record'} style={button}>
              <Plus size={16} />
              Save service record
            </button>
          </form>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const form = event.currentTarget;
              const data = new FormData(form);
              void mutate(
                'Service reminder',
                () =>
                  moduleShellApi.torqueshed.createReminder(String(data.get('vehicleId')), {
                    title: data.get('title'),
                    dueMileage: number(data.get('dueMileage')),
                    dueAt: data.get('dueAt')
                      ? new Date(String(data.get('dueAt'))).toISOString()
                      : undefined,
                  }),
                form,
              );
            }}
            style={{ ...cardStyle, display: 'grid', gap: space.sm }}
          >
            <h2 style={{ margin: 0, color: semantic.text }}>Schedule reminder</h2>
            <label style={label}>
              Vehicle
              <select name="vehicleId" required defaultValue={selectedVehicleId} style={input}>
                {vehicleOptions.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name}
                  </option>
                ))}
              </select>
            </label>
            <label style={label}>
              Reminder
              <input name="title" required style={input} />
            </label>
            <label style={label}>
              Due mileage
              <input name="dueMileage" type="number" min="0" style={input} />
            </label>
            <label style={label}>
              Due date
              <input name="dueAt" type="date" style={input} />
            </label>
            <button disabled={!canWriteModule || !vehicles.length || busy === 'Service reminder'} style={button}>
              <Plus size={16} />
              Save reminder
            </button>
            <h3 style={{ color: semantic.text }}>Open reminders</h3>
            {reminders.map((row) => (
              <div
                key={row.id}
                style={{
                  color: semantic.textMuted,
                  borderTop: `1px solid ${semantic.border}`,
                  paddingTop: 8,
                }}
              >
                {row.title} · {row.status}
              </div>
            ))}
          </form>
        </section>
      )}

      {route.kind==='build-detail'&&route.recordId&&profileScope&&user?.id&&(activeTenant?.id??user.currentTenantId)&&<TorqueShedBuildWorkbench key={profileScope+':'+route.recordId} buildId={route.recordId} tenant={(activeTenant?.id??user.currentTenantId)!} actor={user.id} canWrite={canWriteModule} hrefFor={hrefFor}/>}
      {route.area === 'builds' && route.kind!=='build-detail' && (
        <section
          data-testid="torqueshed-builds"
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(280px,.8fr) minmax(320px,1.3fr)',
            gap: space.lg,
            alignItems: 'start',
          }}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const form = event.currentTarget;
              const data = new FormData(form);
              void mutate(
                'Build',
                () =>
                  moduleShellApi.torqueshed.createBuild({
                    vehicleId: data.get('vehicleId') || undefined,
                    title: data.get('title'),
                    description: data.get('description'),
                    visibility: data.get('visibility'),
                    budgetMinor: number(data.get('budgetMinor')),
                  }),
                form,
              );
            }}
            style={{ ...cardStyle, display: 'grid', gap: space.sm }}
          >
            <h2 style={{ margin: 0, color: semantic.text }}>Start project build</h2>
            <label style={label}>
              Vehicle
              <select name="vehicleId" style={input}>
                <option value="">Unlinked build</option>
                {vehicleOptions.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name}
                  </option>
                ))}
              </select>
            </label>
            <label style={label}>
              Title
              <input name="title" required style={input} />
            </label>
            <label style={label}>
              Description
              <textarea name="description" rows={4} style={input} />
            </label>
            <label style={label}>
              Budget (cents)
              <input name="budgetMinor" type="number" min="0" style={input} />
            </label>
            <label style={label}>
              Visibility
              <select name="visibility" style={input}>
                <option value="private">Private</option>
                <option value="tenant">Team</option>
                <option value="public_build">Public-build eligible</option>
              </select>
            </label>
            <button type="submit" disabled={!canWriteModule} style={button}>
              <Plus size={16} />
              Save build
            </button>
          </form>
          <div style={{ display: 'grid', gap: space.md }}>
            {builds.map((row) => (
              <article key={row.id} style={{ ...cardStyle, borderLeft: '3px solid #f59e0b' }}>
                <h3 style={{ margin: 0, color: semantic.text }}><Link href={hrefFor(`/builds/${row.id}`)} style={{ color: 'inherit' }}>{row.title}</Link></h3>
                <p style={{color:semantic.textMuted,overflowWrap:'anywhere'}}>{row.description||'No description recorded'}</p>
                <div style={{display:'flex',flexWrap:'wrap',gap:8,marginBottom:12}}><span style={{border:'1px solid #8a5b16',borderRadius:5,padding:'4px 8px',color:'#fbbf24',fontWeight:750}}>{String(row.status).replaceAll('_',' ')}</span><span style={{color:'#e7e5e4',padding:'4px 8px'}}>Planned budget: {row.budgetMinor==null?'Not recorded':row.currency==='USD'?money(row.budgetMinor):'Recorded; currency not confirmed as USD'}</span></div>
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    const form = event.currentTarget;
                    const data = new FormData(form);
                    void mutate(
                      'Build task',
                      () =>
                        moduleShellApi.torqueshed.addBuildTask(row.id, {
                          title: data.get('title'),
                        }),
                      form,
                    );
                  }}
                  style={{ display: 'flex', gap: 8 }}
                >
                  <input name="title" required aria-label={`Add task to ${row.title}`} placeholder="Add a build task" style={input} />
                  <button type="submit" disabled={!canWriteModule} style={button}>
                    <Plus size={15} />
                  </button>
                </form>
              </article>
            ))}
            {!builds.length && (
              <div style={{ ...cardStyle, color: semantic.textMuted }}>No build projects yet.</div>
            )}
          </div>
        </section>
      )}

      {route.area === 'diagnostics' && (
        <section
          data-testid="torqueshed-diagnostics"
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(300px,.85fr) minmax(340px,1.4fr)',
            gap: space.lg,
            alignItems: 'start',
          }}
        >
          {route.kind === 'diagnostic-new' && <form onSubmit={diagnosticForm} style={{ ...cardStyle, display: 'grid', gap: space.sm }}>
            <h2 style={{ margin: 0, color: semantic.text }}>Start diagnostic session</h2>
            <label style={label}>
              Vehicle
              {diagnosticVehiclePin ? <>{exactDiagnosticVehicle ? <><input type="hidden" name="vehicleId" value={exactDiagnosticVehicle.id}/><strong>{exactDiagnosticVehicle.year} {exactDiagnosticVehicle.make} {exactDiagnosticVehicle.model}</strong></> : <p role="status">Exact vehicle unavailable or checking access. No other vehicle will be selected.</p>}</> : <select name="vehicleId" required defaultValue={selectedVehicleId} style={input}>
                {vehicleOptions.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name}
                  </option>
                ))}
              </select>}
            </label>
            <label style={label}>
              Title
              <input name="title" required style={input} />
            </label>
            <label style={label}>
              Customer concern
              <textarea name="customerConcern" required rows={3} style={input} />
            </label>
            <label style={label}>
              Symptoms
              <textarea name="symptoms" rows={3} style={input} />
            </label>
            <label style={label}>
              Visibility
              <select name="visibility" style={input}>
                <option value="private">Private</option>
                <option value="tenant">Team</option>
              </select>
            </label>
            <button disabled={!canWriteModule || busy==='Diagnostic session' || (diagnosticVehiclePin?!exactDiagnosticVehicle:!vehicles.length)} style={button}>
              <Plus size={16} />
              Start session
            </button>
          </form>}
          <div style={{ display: 'grid', gap: space.md }}>
            {route.kind === 'diagnostics' && <>
            {diagnostics.map((row) => (
              <button
                key={row.id}
                data-record-id={row.id}
                onClick={() => router.push(hrefFor(`/diagnostics/${row.id}`))}
                style={{
                  ...cardStyle,
                  textAlign: 'left',
                  cursor: 'pointer',
                  background: semantic.bg,
                  color: semantic.text,
                  borderLeft: '3px solid #f59e0b',
                }}
              >
                <strong>{row.title}</strong>
                <div style={{ color: semantic.textMuted, marginTop: 5 }}>
                  {row.nickname || `${row.year ?? ''} ${row.make ?? ''} ${row.model ?? ''}`} ·{' '}
                  {row.status}
                </div>
              </button>
            ))}
            {!diagnostics.length && !loading && (
              <article style={{ ...cardStyle, color: semantic.textMuted }}>
                <h2 style={{ marginTop: 0, color: semantic.text }}>No diagnostic sessions yet</h2>
                <p style={{ marginBottom: space.md }}>
                  Start an evidence-first diagnostic to record the concern, codes, tests, findings, and verified repair.
                </p>
                {canWriteModule && <Link href={hrefFor('/diagnostics/new')} style={{ ...button, textDecoration: 'none' }}>
                  <Plus size={16} /> Start diagnostic
                </Link>}
              </article>
            )}
            </>}
            {diagnosticDetail && (
              <DiagnosticDetail
                key={creditScope+':'+diagnosticDetail.diagnostic.id}
                detail={diagnosticDetail}
                tenant={activeTenant?.id??user?.currentTenantId??''}
                actor={user?.id??''}
                busy={busy}
                canWrite={canWriteModule}
                canManageTraining={canManageModule}
                mutate={mutate}
                refresh={() => openDiagnostic(diagnosticDetail.diagnostic.id)}
                showAssist={route.kind === 'diagnostic-assist'}
                assistHref={hrefFor(`/diagnostics/${diagnosticDetail.diagnostic.id}/assist`)}
                creditsHref={hrefFor(`/billing/credits?diagnostic=${encodeURIComponent(diagnosticDetail.diagnostic.id)}`)}
              />
            )}
          </div>
        </section>
      )}

      {route.area === 'templates' && (
        <section
          data-testid="torqueshed-templates"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit,minmax(310px,1fr))',
            gap: space.lg,
            alignItems: 'start',
          }}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const form = event.currentTarget;
              const data = new FormData(form);
              void mutate(
                'Diagnostic template',
                () =>
                  moduleShellApi.torqueshed.createTemplate({
                    name: data.get('name'),
                    description: data.get('description'),
                    concernPattern: data.get('concernPattern'),
                    visibility: data.get('visibility'),
                    testPlan: String(data.get('testPlan') || '')
                      .split('\n')
                      .filter(Boolean)
                      .map((title) => ({ title })),
                  }),
                form,
              );
            }}
            style={{ ...cardStyle, display: 'grid', gap: space.sm }}
          >
            <h2 style={{ margin: 0, color: semantic.text }}>Diagnostic template</h2>
            <label style={label}>
              Name
              <input name="name" required style={input} />
            </label>
            <label style={label}>
              Concern pattern
              <textarea name="concernPattern" rows={2} style={input} />
            </label>
            <label style={label}>
              Test plan (one step per line)
              <textarea name="testPlan" rows={5} style={input} />
            </label>
            <label style={label}>
              Visibility
              <select name="visibility" style={input}>
                <option value="private">Private</option>
                <option value="tenant">Team</option>
              </select>
            </label>
            <button type="submit" disabled={!canWriteModule} style={button}>
              <Plus size={16} />
              Save template
            </button>
            {templates.map((row) => (
              <div
                key={row.id}
                style={{
                  borderTop: `1px solid ${semantic.border}`,
                  paddingTop: 8,
                  color: semantic.text,
                }}
              >
                {row.name}
                <span style={{ float: 'right', color: semantic.textMuted }}>{row.visibility}</span>
              </div>
            ))}
          </form>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const form = event.currentTarget;
              const data = new FormData(form);
              void mutate(
                'Vendor',
                () =>
                  moduleShellApi.torqueshed.createVendor({
                    name: data.get('name'),
                    website: data.get('website'),
                    phone: data.get('phone'),
                    email: data.get('email'),
                  }),
                form,
              );
            }}
            style={{ ...cardStyle, display: 'grid', gap: space.sm }}
          >
            <h2 style={{ margin: 0, color: semantic.text }}>Parts and service vendor</h2>
            <label style={label}>
              Name
              <input name="name" required style={input} />
            </label>
            <label style={label}>
              Website
              <input name="website" type="url" style={input} />
            </label>
            <label style={label}>
              Phone
              <input name="phone" style={input} />
            </label>
            <label style={label}>
              Email
              <input name="email" type="email" style={input} />
            </label>
            <button type="submit" disabled={!canWriteModule} style={button}>
              <Plus size={16} />
              Save vendor
            </button>
            {vendors.map((row) => (
              <div
                key={row.id}
                style={{
                  borderTop: `1px solid ${semantic.border}`,
                  paddingTop: 8,
                  color: semantic.text,
                }}
              >
                {row.name}
              </div>
            ))}
          </form>
        </section>
      )}
    </ModuleApplicationShell>
  );
}

type TorqueCreditLedger = Awaited<ReturnType<typeof moduleShellApi.torqueshed.getTokenLedger>>;

function TorqueProfilePanel({ email, organization, garageHref, journalHref, preferenceScope, userId, tenantId, canWrite, vehicleHref }: {
  email: string; organization: string; garageHref: string; journalHref: string; preferenceScope: string | null;userId?:string|null;tenantId?:string|null;canWrite:boolean;vehicleHref:(id:string)=>string;
}) {
  const [appearance, setAppearance] = useState<GarageAppearance>(DEFAULT_GARAGE_APPEARANCE);
  const [styleNotice, setStyleNotice] = useState('');
  const garageStyle = GARAGE_STYLES.find((style) => style.name === appearance.styleName) ?? GARAGE_STYLES[0];
  const cover = GARAGE_COVERS.find(({ id }) => id === appearance.coverId) ?? GARAGE_COVERS[0];
  useEffect(() => {
    try { setAppearance(readGarageAppearance(window.localStorage, preferenceScope)); }
    catch { setAppearance(DEFAULT_GARAGE_APPEARANCE); }
    setStyleNotice('');
  }, [preferenceScope]);

  function updateAppearance(next: GarageAppearance) {
    setAppearance(next);
    try {
      const saved = saveGarageAppearance(window.localStorage, preferenceScope, next);
      setStyleNotice(saved ? 'Saved on this browser.' : 'Preview only. This browser did not save your choice.');
    } catch { setStyleNotice('Preview only. This browser did not save your choice.'); }
  }

  return (
    <section data-testid="torqueshed-profile-route" className="ts28-grid">
      <article style={{ ...cardStyle, gridColumn: '1 / -1', overflow: 'hidden', padding: 0 }}>
        <div data-testid="torqueshed-profile-cover" style={{
          minHeight: 250, padding: 'clamp(20px, 5vw, 56px)', display: 'grid', alignContent: 'end',
          background: `linear-gradient(90deg,rgba(8,10,12,.97),rgba(8,10,12,.82) 48%,rgba(8,10,12,.22)), linear-gradient(0deg,rgba(8,10,12,.82),transparent 70%), url("${cover.image}") ${cover.position} / cover #080a0c`,
          borderTop: `5px solid ${garageStyle.accent}`,
        }}>
          <div style={{display:'flex',alignItems:'center',gap:10}}><Image src="/app-brand/torqueshed-mark.svg" alt="" width={40} height={40} unoptimized/><p style={{ margin:0,color:garageStyle.accent,letterSpacing:'.16em',fontWeight:900 }}>TORQUESHED GARAGE</p></div>
          <h2 style={{ margin: '6px 0', fontSize: 'clamp(2rem, 5vw, 4rem)', lineHeight: 1, letterSpacing: '-.05em', color: '#fff' }}>Built, not bought.</h2>
          <p style={{ color: '#e5e7eb', maxWidth: 390 }}>From the first wrench turn to the last shakedown. Keep the whole build story together.</p>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <Link style={{ ...button, textDecoration: 'none' }} href={garageHref}>Open garage</Link>
            <Link style={{ ...button, background: '#111315', color: '#fff', border: '1px solid #a8a29e', textDecoration: 'none' }} href={journalHref}>Open build journal</Link>
          </div>
        </div>
      </article>
      {preferenceScope&&userId&&tenantId&&<TorqueShedOwnerProfile key={preferenceScope+':builder'} tenant={tenantId} actor={userId} canWrite={canWrite} appearance={appearance}/>}
      <article style={{...cardStyle,gridColumn:'1/-1',padding:0,overflow:'hidden'}} aria-label="Local garage appearance">
        <header style={{padding:'16px 16px 0'}}><span className="ts28-kicker">Garage editorial design / browser only</span><h2 style={{margin:'5px 0'}}>Make your garage look like yours</h2><p className="ts28-muted">Choose local cover artwork and accent independently of your account profile.</p></header>
        <fieldset aria-describedby="torqueshed-cover-privacy" style={{ border: 0, margin: 0, minWidth: 0, padding: 16 }}>
          <legend style={{ marginLeft: 16, paddingTop: 12, fontWeight: 800 }}>Cover photo</legend>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 156px), 1fr))', gap: 10 }}>
            {GARAGE_COVERS.map(({ id, name, image, position }) => {
              const selected = id === cover.id;
              return (
                <label key={id} style={{
                  display: 'grid', gap: 8, padding: 8, borderRadius: 8, minWidth: 0, cursor: 'pointer',
                  border: `2px solid ${selected ? garageStyle.accent : semantic.border}`,
                }}>
                  <span aria-hidden="true" style={{
                    display: 'block', height: 'clamp(60px, 16vw, 110px)', borderRadius: 4,
                    background: `url("${image}") ${position} / cover #080a0c`,
                  }} />
                  <span style={{ minHeight: 44, display: 'flex', alignItems: 'center', gap: 6, overflowWrap: 'anywhere' }}>
                    <input type="radio" name="torqueshed-cover-photo" checked={selected} onChange={() => {
                      updateAppearance({ ...appearance, coverId: id });
                    }} />
                    {name}
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
        <fieldset aria-describedby="torqueshed-cover-privacy" style={{ border: 0, margin: 0, minWidth: 0, padding: 16 }}>
          <legend style={{ marginLeft: 16, paddingTop: 12, fontWeight: 800 }}>Cover accent</legend>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            {GARAGE_STYLES.map(({ name, accent }) => (
              <label key={name} style={{ display: 'inline-flex', minHeight: 44, alignItems: 'center', gap: 6, color: accent }}>
                <input type="radio" name="torqueshed-cover-accent" checked={name === garageStyle.name} onChange={() => {
                  updateAppearance({ ...appearance, styleName: name });
                }} />{name}
              </label>
            ))}
          </div>
          <small id="torqueshed-cover-privacy" style={{ color: semantic.textMuted }}>Cover choices stay in this browser. Nothing is published or synced.</small>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 10 }}>
            <span style={{ color: semantic.textMuted, fontSize: 13 }}>Saved separately for your signed-in account and organization.</span>
            <button type="button" style={{ ...button, minHeight: 44, background: '#111315', border: '1px solid #a8a29e', color: '#fff' }} onClick={() => updateAppearance(DEFAULT_GARAGE_APPEARANCE)}>Reset garage appearance</button>
          </div>
          {styleNotice && <div role="status" style={{ color: semantic.textMuted, marginTop: 6 }}>{styleNotice}</div>}
        </fieldset>
      </article>
      {preferenceScope&&userId&&tenantId&&<TorqueShedFeatureGarage key={preferenceScope} userId={userId} tenantId={tenantId} scope={preferenceScope} appearance={appearance} garageHref={garageHref} vehicleHref={vehicleHref} canWrite={canWrite}/>}
      <article style={cardStyle}>
        <h2 style={{ marginTop: 0 }}>Your TorqueShed account</h2>
        <p style={{ color: semantic.textMuted }}>TorqueShed uses your OperatorOS sign-in, so you do not need a second account or password.</p>
        <div className="ts28-row"><div><strong>{email}</strong><small>Signed-in identity</small></div><ShieldCheck size={18} color="#f59e0b" /></div>
        <div className="ts28-row"><div><strong>{organization}</strong><small>Active organization</small></div><Wrench size={18} color="#f59e0b" /></div>
      </article>
      <article style={cardStyle}>
        <h2 style={{ marginTop: 0 }}>Account and security</h2>
        <p style={{ color: semantic.textMuted }}>Manage your profile, password, organization access, roles, plan, and billing in OperatorOS.</p>
        <a href={DEFAULT_OPERATOROS_NAVIGATION_URLS.profileUrl} style={{ ...button, textDecoration: 'none' }}>Open OperatorOS profile and security</a>
      </article>
    </section>
  );
}

function TorqueCreditBalanceChip({ href }: { href: string }) {
  const [ledger, setLedger] = useState<TorqueCreditLedger | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    let active = true;
    void moduleShellApi.torqueshed.getTokenLedger().then((next) => {
      if (active) setLedger(next);
    }).catch(() => {
      if (active) setUnavailable(true);
    });
    return () => { active = false; };
  }, []);
  return (
    <Link
      href={href}
      data-testid="torqueshed-credit-balance"
      style={{ minHeight: 38, display: 'inline-flex', alignItems: 'center', gap: 7, padding: '7px 10px', borderRadius: 8, border: '1px solid #f59e0b66', color: '#fbbf24', textDecoration: 'none', fontWeight: 800 }}
      title={unavailable ? 'Credit balance is temporarily unavailable' : 'Open credits and usage'}
    >
      <Coins size={16} /> {unavailable ? 'Credits unavailable' : ledger ? `${ledger.availableBalance.toLocaleString()} credits` : 'Loading credits…'}
    </Link>
  );
}

function TorqueCreditsPanel({ diagnostics, canWrite, creditScope, platformAdmin, hrefFor }: { diagnostics: TorqueShedDiagnostic[]; canWrite: boolean; creditScope:string; platformAdmin:boolean; hrefFor:(path:string)=>string }) {
  const searchParams = useSearchParams();
  const requestedDiagnostic = searchParams.get('diagnostic') ?? '';
  const requestedPurchase = searchParams.get('purchase') ?? '';
  // Null means the ordinary first choice; an explicit empty choice must stay empty.
  const [diagnosticChoice, setSelectedDiagnosticId] = useState<string | null>(requestedDiagnostic || null);
  const [intent, setIntent] = useState<TorquePurchaseIntent|null>(null);
  const intentRef=useRef<TorquePurchaseIntent|null>(null);
  const storageKey=`torqueshed:checkout-intent:${creditScope}`;
  const [storageReady,setStorageReady]=useState(false);
  const [storageError,setStorageError]=useState('');
  const selectedDiagnosticId = intent?.diagnosticSessionId ?? diagnosticChoice ?? diagnostics[0]?.id ?? '';
  const [status, setStatus] = useState<TorqueAssistStatus | null>(null);
  const [ledger, setLedger] = useState<TorqueCreditLedger | null>(null);
  const [creditLoadFinished, setCreditLoadFinished] = useState(false);
  const creditRead = useRef(0);
  const previewRead=useRef(0);
  const [preview,setPreview]=useState<{diagnosticId:string;state:'loading'|'unavailable'|'ready';units?:number}|null>(null);
  const mounted = useRef(false);
  const [purchaseStatus, setPurchaseStatus] = useState<TorqueTokenPurchaseStatus | null>(null);
  const [purchaseReference, setPurchaseReference] = useState(requestedPurchase);
  const statusRead=useRef(0);
  const purchaseInFlight=useRef(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState<TorqueErrorPresentation | null>(null);
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    if (!mounted.current) return;
    const read = ++creditRead.current;
    previewRead.current++;setPreview(null);
    setCreditLoadFinished(false);
    setStatus(null);
    setLedger(null);
    const settled = await Promise.allSettled([
      moduleShellApi.torqueshed.getTorqueAssistStatus(),
      moduleShellApi.torqueshed.getTokenLedger(),
    ] as const);
    if (!mounted.current || read !== creditRead.current) return;
    if (settled[0].status === 'fulfilled') setStatus(settled[0].value);
    if (settled[1].status === 'fulfilled') setLedger(settled[1].value);
    setCreditLoadFinished(true);
  }, []);

  useEffect(() => {
    mounted.current = true;
    void load();
    return () => { mounted.current = false; creditRead.current++; previewRead.current++; };
  }, [load]);
  const rememberIntent = useCallback((next:TorquePurchaseIntent|null):boolean => {
    try {
      if(next)window.sessionStorage.setItem(storageKey,JSON.stringify(next));
      else window.sessionStorage.removeItem(storageKey);
      intentRef.current=next;
      setIntent(next);
      setStorageError('');
      return true;
    } catch {
      setStorageError('The checkout reference could not be saved in this browser. Check the existing purchase before starting another.');
      return false;
    }
  },[storageKey]);

  useEffect(()=>{
    try {
      const existing=readPurchaseIntent(window.sessionStorage.getItem(storageKey));
      intentRef.current=existing;
      setIntent(existing);
      if(existing?.purchaseId)setPurchaseReference(existing.purchaseId);
      else {
        // The canonical module rewrite can hydrate the router query after the
        // initial render. Resolve the actual browser return reference before
        // enabling checkout or starting exact status verification.
        const browserPurchase=new URLSearchParams(window.location.search).get('purchase') ?? '';
        if(browserPurchase || requestedPurchase)setPurchaseReference(browserPurchase || requestedPurchase);
      }
      // Preserve the exact return ID for a saved but not yet bound checkout.
      // The scoped server receipt must match the original request key before binding.
      setStorageReady(true);
    } catch {
      setStorageError('The saved checkout reference could not be read. Check purchase history or contact support before starting another checkout.');
    }
  },[storageKey,requestedPurchase]);

  const refreshPurchaseStatus = useCallback(async (purchaseId = purchaseReference) => {
    if (!purchaseId || !mounted.current) return null;
    const active=intentRef.current;
    if(active?.purchaseId && active.purchaseId!==purchaseId)return null;
    const read=++statusRead.current;
    try {
      const next = await moduleShellApi.torqueshed.getTorqueTokenPurchaseStatus(purchaseId);
      if(!mounted.current||read!==statusRead.current)return null;
      const current=intentRef.current;
      if(!exactPurchaseStatus(purchaseId,next,current)) {
        setNotice('The exact checkout status could not be verified. No credit or payment outcome is confirmed.');
        return null;
      }
      if(current && !current.purchaseId && !next.terminal){
        const bound={...current,purchaseId};
        if(!rememberIntent(bound)){
          // The persisted unbound request remains valid for exact read-only
          // recovery. In-memory identity blocks another purchase meanwhile.
          intentRef.current=bound;
          setIntent(bound);
        }
      }
      setPurchaseStatus(next);
      setPurchaseReference(purchaseId);
      if(next.terminal && current){
        if(!rememberIntent(null))return null;
        setSelectedDiagnosticId(current.diagnosticSessionId);
      }
      if (next.state === 'credited' && next.credited) {
        setNotice('Credits added. Refreshing the authoritative available balance.');
        await load();
      } else setNotice(['creating_checkout','checkout_open','payment_pending'].includes(next.state)
        ? 'Verifying payment. Returning from checkout does not add credits by itself.' : purchaseMessage(next));
      return next;
    } catch (next) {
      if(mounted.current&&read===statusRead.current)setError(translateTorqueShedError(next));
      return null;
    }
  }, [load, purchaseReference, rememberIntent]);

  useEffect(() => {
    if(!storageReady || !/^[0-9a-f-]{36}$/iu.test(purchaseReference))return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    const delays = [1_000, 2_000, 3_000, 5_000, 8_000, 13_000];
    setNotice('Verifying payment. Returning from checkout does not add credits by itself.');
    const poll = async () => {
      const next = await refreshPurchaseStatus(purchaseReference);
      if (stopped || !next || next.terminal) return;
      if (attempt < delays.length) timer = setTimeout(poll, delays[attempt++]);
    };
    void poll();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [purchaseReference, refreshPurchaseStatus, storageReady]);

  const recoveryRequest=useRef<AbortController|null>(null);
  useEffect(()=>()=>recoveryRequest.current?.abort(),[]);
  async function recoverOriginalPurchase(){
    const current=intentRef.current,tenant=getActiveTenantId();
    if(!current||current.purchaseId||!tenant||busy||recoveryRequest.current||!mounted.current||!navigator.onLine)return;
    const c=new AbortController();recoveryRequest.current=c;setBusy('recover');setError(null);setNotice('');
    try{
      const response=await fetch('/api/modules/torqueshed/token-purchases/recovery',{method:'GET',credentials:'same-origin',redirect:'error',cache:'no-store',
        headers:{'X-Tenant-Id':tenant,'Idempotency-Key':current.key},signal:c.signal});
      if(c.signal.aborted||!mounted.current||getActiveTenantId()!==tenant||intentRef.current?.key!==current.key)return;
      if(response.status===404){setNotice('The original purchase is not recorded at this check. Keep the exact saved request; no checkout or money movement was attempted.');return;}
      if(!response.ok||!response.headers.get('cache-control')?.includes('no-store'))throw Error('Original purchase recovery unavailable.');
      const v=await response.json() as TorqueTokenPurchaseStatus;
      if(c.signal.aborted||!mounted.current||getActiveTenantId()!==tenant||intentRef.current?.key!==current.key)return;
      if(!exactPurchaseStatus(v.purchaseId,v,current))throw Error('The original request and stored purchase did not match.');
      // Exact request-key match is independently verified by the canonical
      // status read before the original intent is bound or cleared.
      await refreshPurchaseStatus(v.purchaseId);
    }catch(e){if(!c.signal.aborted&&mounted.current)setNotice('The original purchase could not be confirmed. Keep its reference; no additional checkout was requested.');}
    finally{if(recoveryRequest.current===c){recoveryRequest.current=null;if(mounted.current)setBusy('');}}
  }
  const returnLocked=Boolean(purchaseReference && (!purchaseStatus || purchaseStatus.purchaseId!==purchaseReference || !purchaseStatus.terminal));
  const activeQuote=intent&&status?.packages.find(item=>item.key===intent.packageKey);
  const canResume=Boolean(intent&&activeQuote&&status?.purchaseReadiness.ready&&matchesPurchaseQuote(intent,intent.diagnosticSessionId,activeQuote,status.purchaseReadiness));

  async function purchase(packageKey: string) {
    if (!canWrite || purchaseInFlight.current || busy || !storageReady || storageError || !creditLoadFinished || !ledger ||
      !status?.purchaseReadiness.ready || !diagnostics.some((diagnostic) => diagnostic.id === selectedDiagnosticId)) return;
    const quote=status.packages.find(item=>item.key===packageKey);
    if(!quote)return;
    const current=intentRef.current;
    if(current?!matchesPurchaseQuote(current,selectedDiagnosticId,quote,status.purchaseReadiness):returnLocked)return;
    const nextIntent=current??newPurchaseIntent(selectedDiagnosticId,quote,status.purchaseReadiness,key(`token-purchase:${packageKey}`));
    if(!nextIntent||!rememberIntent(nextIntent)){
      setNotice('The exact checkout quote could not be saved. No new checkout was requested.');
      return;
    }
    purchaseInFlight.current=true;
    setBusy(packageKey);
    setError(null);
    setNotice('');
    if(!current){statusRead.current++;setPurchaseStatus(null);setPurchaseReference('');}
    try {
      const next = await moduleShellApi.torqueshed.purchaseTorqueTokens(
        { diagnosticSessionId: nextIntent.diagnosticSessionId, packageKey:nextIntent.packageKey },
        nextIntent.key,
      );
      if(!mounted.current || intentRef.current?.key!==nextIntent.key)return;
      if(!exactCheckoutPurchase(nextIntent,next.purchase)){
        setNotice('The exact checkout response could not be verified. Retry only this original request.');
        return;
      }
      const purchaseId=String(next.purchase.id);
      const boundIntent={...nextIntent,purchaseId};
      if(!rememberIntent(boundIntent)){
        // Preserve the exact receipt in memory for read-only status even when
        // the storage write failed; the earlier persisted retry key is intact.
        intentRef.current=boundIntent;
        setIntent(boundIntent);
        setPurchaseReference(purchaseId);
        return;
      }
      setPurchaseReference(purchaseId);
      const checkoutUrl = next.purchase.providerCheckoutUrl;
      if (['checkout_open','checkout_created','creating_checkout'].includes(String(next.purchase.status)) &&
        typeof checkoutUrl === 'string' && checkoutUrl.startsWith('https://')) {
        window.location.assign(checkoutUrl);
        return;
      }
      setNotice('Checkout reference recovered. Credits appear only after verified settlement.');
      if(purchaseReference===purchaseId)await refreshPurchaseStatus(purchaseId);
    } catch (next) {
      if(mounted.current)setError(translateTorqueShedError(next));
    } finally {
      purchaseInFlight.current=false;
      if(mounted.current)setBusy('');
    }
  }

  const selectedDiagnosticExists = diagnostics.some((diagnostic) => diagnostic.id === selectedDiagnosticId);
  const selectedDiagnostic=diagnostics.find(diagnostic=>diagnostic.id===selectedDiagnosticId);
  const exactBalance=creditLoadFinished&&status?.ledgerAuthoritative===true&&ledger&&
    Number.isSafeInteger(ledger.availableBalance)&&ledger.availableBalance>=0&&status.availableBalance===ledger.availableBalance?ledger.availableBalance:null;
  const selectedPreview=preview?.diagnosticId===selectedDiagnosticId&&selectedDiagnosticExists?preview:null;
  const estimate=selectedPreview?.state==='ready'&&typeof selectedPreview.units==='number'?selectedPreview.units:null;
  const shortfall=estimate!==null&&exactBalance!==null?Math.max(0,estimate-exactBalance):null;
  async function previewCreditPlan(){
    if(!selectedDiagnosticExists||!creditLoadFinished||!mounted.current||busy||intent||returnLocked)return;
    const id=selectedDiagnosticId,read=++previewRead.current;
    setPreview({diagnosticId:id,state:'loading'});
    try{
      const current=await moduleShellApi.torqueshed.getTorqueAssistContext(id);
      if(!mounted.current||read!==previewRead.current)return;
      if(current.diagnosticSessionId!==id||!Number.isSafeInteger(current.estimatedUnits)||current.estimatedUnits<=0)throw Error('Unconfirmed estimate');
      setPreview({diagnosticId:id,state:'ready',units:current.estimatedUnits});
    }catch{if(mounted.current&&read===previewRead.current)setPreview({diagnosticId:id,state:'unavailable'});}
  }
  const eligiblePackages=status?.purchaseReadiness.ready&&['test','live'].includes(status.purchaseReadiness.providerMode)?status.packages.filter(pack=>
    Number.isSafeInteger(pack.units)&&pack.units>0&&Number.isSafeInteger(pack.amountMinor)&&pack.amountMinor>=0&&typeof pack.currency==='string'&&pack.currency.toLowerCase()==='usd'):[];

  const sufficientPack=shortfall!==null&&shortfall>0?eligiblePackages.filter(p=>p.units>=shortfall&&p.amountMinor>0)
    .sort((a,b)=>a.amountMinor-b.amountMinor||a.units-b.units)[0]:undefined;
  const paymentsDisabled = !canWrite || Boolean(busy) || !storageReady || Boolean(storageError) || !creditLoadFinished || !ledger || !status?.purchaseReadiness.ready || !selectedDiagnosticExists || Boolean(intent) || returnLocked;
  const creditsLabel = (balance?: number) => balance?.toLocaleString() ?? (creditLoadFinished ? 'Unavailable' : 'Loading…');
  return (
    <section data-testid="torqueshed-credits-route" style={{ display: 'grid', gap: space.lg }}>
      <div style={{ ...cardStyle, display: 'grid', gap: 12 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <h2 style={{ margin: 0 }}>Credit balances</h2>
          <button type="button" style={button} disabled={!creditLoadFinished || Boolean(busy)} onClick={() => void load()}><RefreshCw size={16} aria-hidden="true" /> Refresh credits and pricing</button>
        </div>
        <div className="ts28-stats" aria-label="TorqueShed credit balance" aria-busy={!creditLoadFinished}>
          <b>{creditsLabel(ledger?.availableBalance ?? status?.availableBalance)}<small>Available credits</small></b>
          <b>{creditsLabel(ledger?.reservedUnits ?? status?.reservedUnits)}<small>Credits currently in use</small></b>
          <b>{creditsLabel(ledger?.ledgerBalance ?? status?.ledgerBalance)}<small>Total credits</small></b>
        </div>
      </div>

      {storageError && <p role="alert">{storageError}</p>}
      {error && (
        <div role="alert" data-error-code={error.code} style={{ ...cardStyle, borderColor: semantic.accentDanger, color: semantic.accentDanger }}>
          <strong>{error.message}</strong>
          {error.administratorAction && <details style={{ color: semantic.textMuted, marginTop: 6 }}><summary>Administrator details</summary>{error.administratorAction}</details>}
        </div>
      )}
      {notice && <div role="status" style={{ ...cardStyle, borderColor: '#16a34a77', color: semantic.accentSuccess }}>{notice}</div>}
      {!canWrite && <div role="status" data-testid="torqueshed-credits-read-only" style={{ ...cardStyle, borderColor: '#fbbf24', color: '#fde68a' }}>You can review your credit balance and purchase history. Edit access is required before TorqueShed can open a checkout or spend credits on a new analysis.</div>}
      {purchaseStatus && (
        <div data-testid="torque-purchase-status" style={{ ...cardStyle, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <span><strong>{purchaseMessage(purchaseStatus)}</strong><br /><small style={{ color: semantic.textMuted }}>{status?.packages.find((item) => item.key === purchaseStatus.packageKey)?.name ?? 'Diagnostic credit package'} · {purchaseStatus.units.toLocaleString()} credits · {money(purchaseStatus.amountMinor)}</small><details style={{ color: semantic.textMuted, marginTop: 4 }}><summary>Technical details</summary><code>{purchaseStatus.packageKey}</code></details></span>
          <button type="button" onClick={() => void refreshPurchaseStatus()} style={{ ...button, minHeight: 36, padding: '7px 10px' }}><RefreshCw size={14} /> Refresh status</button>
        </div>
      )}

      <article style={cardStyle}>
        <h2 style={{ marginTop: 0 }}>Buy diagnostic credits</h2>
        {intent && <div role="status" style={{ ...cardStyle, marginBottom:12 }}>
          <strong>One checkout is unresolved</strong>
          <p>{intent.packageKey} · {intent.units.toLocaleString()} credits · {new Intl.NumberFormat(undefined,{style:'currency',currency:intent.currency.toUpperCase()}).format(intent.amountMinor/100)}. The original diagnostic, quote and request key are retained in this browser.</p>
          <button type="button" style={button} disabled={!canWrite||Boolean(busy)||!canResume||!selectedDiagnosticExists||!ledger||!creditLoadFinished||Boolean(storageError)}
            onClick={()=>void purchase(intent.packageKey)}>{intent.purchaseId?'Resume exact checkout':'Retry exact checkout'}</button>
          {!intent.purchaseId&&<button type="button" style={button} disabled={Boolean(busy)} onClick={()=>void recoverOriginalPurchase()}>Find original purchase by saved reference (read only)</button>}
          {(intent.purchaseId || purchaseReference) && <button type="button" style={button} disabled={Boolean(busy)} onClick={()=>void refreshPurchaseStatus(intent.purchaseId ?? purchaseReference)}>Check exact purchase status</button>}
          {!canResume && <p>Current pricing or payment mode could not be matched. Check the original status before retrying.</p>}
        </div>}
        {!intent && returnLocked && <div role="status"><p>Verify the returned purchase before opening another checkout.</p><button type="button" style={button} onClick={()=>void refreshPurchaseStatus()}>Check purchase status</button></div>}

        {status?.purchaseReadiness.ready && status.purchaseReadiness.providerMode === 'test' && (
          <p data-testid="torque-credit-test-mode" style={{ color: semantic.accentWarning }}>
            Test-mode credit packs. No real money will be charged.
          </p>
        )}
        <p style={{ color: semantic.textMuted }}>Choose the diagnostic these credits will support. Credits are added only after the payment service confirms payment.</p>
        {selectedDiagnosticId && !selectedDiagnosticExists && diagnostics.length > 0 && (
          <p id="torque-credit-diagnostic-unavailable" role="status" style={{ color: semantic.accentWarning }}>
            That diagnostic is not available. Select a diagnostic from this garage.
          </p>
        )}
        <label style={label}>
          Diagnostic session
          <select aria-label="Diagnostic session for credit purchase" disabled={Boolean(busy)||Boolean(intent)||returnLocked} aria-describedby={selectedDiagnosticId && !selectedDiagnosticExists && diagnostics.length > 0 ? 'torque-credit-diagnostic-unavailable' : undefined} value={selectedDiagnosticExists ? selectedDiagnosticId : ''} onChange={(event) => {previewRead.current++;setPreview(null);setSelectedDiagnosticId(event.target.value);}} style={input}>
            <option value="">Select a diagnostic</option>
            {diagnostics.map((diagnostic) => <option key={diagnostic.id} value={diagnostic.id}>{diagnostic.title}</option>)}
          </select>
        </label>
        <section data-testid="torque-credit-plan" aria-label="Diagnostic credit planner" style={{...cardStyle,display:'grid',gap:10,marginTop:space.md,borderInlineStart:'3px solid #f59e0b',minWidth:0}}>
          <div style={{display:'flex',justifyContent:'space-between',flexWrap:'wrap',gap:8,alignItems:'center'}}><div><small>WORKSHOP / COST CHECK</small><h3 style={{margin:'4px 0'}}>Plan this diagnosis before spending</h3></div>
            <button type="button" style={button} disabled={!selectedDiagnosticExists||!creditLoadFinished||Boolean(busy)||Boolean(intent)||returnLocked||selectedPreview?.state==='loading'} onClick={()=>void previewCreditPlan()}>Check current analysis estimate</button></div>
          <p style={{margin:0,color:semantic.textMuted}}>Read-only check of the selected garage diagnostic and existing credit balance. No analysis, purchase, reservation or charge is started.</p>
          {selectedPreview?.state==='loading'&&<p role="status">Checking the current diagnostic context…</p>}
          {selectedPreview?.state==='unavailable'&&<p role="status">The exact analysis estimate is unavailable. Recheck the diagnostic or refresh credits and pricing.</p>}
          {estimate!==null&&<>
            <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,10rem),1fr))',gap:10}}>
              <div><small>Current estimated requirement</small><br/><strong>{estimate.toLocaleString()} credits</strong></div>
              <div><small>Confirmed available balance</small><br/><strong>{exactBalance===null?'Refresh needed':exactBalance.toLocaleString()+' credits'}</strong></div>
              <div><small>Estimated additional credits</small><br/><strong>{shortfall===null?'Unconfirmed':shortfall.toLocaleString()+' credits'}</strong></div>
            </div>
            <p style={{margin:0}}>{exactBalance===null?'The current status and ledger balance could not be reconciled. Refresh both before planning a purchase.':shortfall===0?'Available credits cover this current estimate. No extra pack is indicated by this preview.':'The current estimate exceeds the confirmed available balance. Compare an eligible single pack below before deciding.'}</p>
            <p style={{margin:0,color:semantic.textMuted}}>Analysis provider: {status?.provider.state==='configured'?'Configured':status?.provider.state==='test'?'Test only':status?.provider.state==='disabled'?'Disabled':'Unconfirmed'}. {status?.provider.state==='disabled'?'No analysis is available until the provider is configured.':''} Actual usage and eligibility are revalidated when an analysis is requested.</p>
            {shortfall!==null&&shortfall>0&&eligiblePackages.length>0&&<div aria-label="Read-only eligible credit pack comparison" style={{display:'grid',gap:6}}>
              {status?.purchaseReadiness.providerMode==='test'&&<small>Test prices only; no real purchase is represented.</small>}
              {eligiblePackages.map(pack=><div key={pack.key} style={{display:'flex',justifyContent:'space-between',flexWrap:'wrap',gap:8,borderTop:`1px solid ${semantic.border}`,paddingTop:8}}><strong>{pack.name}{sufficientPack?.key===pack.key?' · Lowest priced single pack covering this estimate':''}</strong><span>{pack.units.toLocaleString()} credits · {money(pack.amountMinor)}</span><small>{pack.units>=shortfall?`${(pack.units-shortfall).toLocaleString()} credits above this estimated gap`:`${(shortfall-pack.units).toLocaleString()} credits still short`}</small></div>)}
            </div>}
            {shortfall!==null&&shortfall>0&&eligiblePackages.length>0&&!sufficientPack&&<p>No single current pack covers the estimated gap. Recheck the estimate before choosing a purchase; nothing is ordered automatically.</p>}
            {shortfall!==null&&shortfall>0&&!eligiblePackages.length&&<p style={{margin:0,color:semantic.textMuted}}>No verified eligible pack comparison is available. Review the checkout readiness below.</p>}
          </>}
          {selectedDiagnostic&&<Link href={hrefFor(`/diagnostics/${encodeURIComponent(selectedDiagnostic.id)}/assist`)} style={{...button,justifySelf:'start',textDecoration:'none'}}>Review selected diagnostic in Torque Assist</Link>}
        </section>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(210px,1fr))', gap: 10, marginTop: space.md }}>
          {status?.packages.map((tokenPackage) => (
            <button type="button" key={tokenPackage.key} disabled={paymentsDisabled} onClick={() => void purchase(tokenPackage.key)} style={{ ...button, minHeight: 76, background: semantic.bgPanel, color: semantic.text, border: `1px solid ${semantic.border}`, display: 'grid' }}>
              <span>{tokenPackage.name}</span><small>{tokenPackage.units.toLocaleString()} credits · {money(tokenPackage.amountMinor)}</small>
            </button>
          ))}
        </div>
        {!diagnostics.length && <p style={{ color: semantic.accentWarning }}>Start a diagnostic first so the credits are applied to the correct vehicle issue.</p>}
        {creditLoadFinished && !ledger && status?.purchaseReadiness.ready && <p role="status" style={{ color: semantic.accentWarning }}>
          The credit ledger could not load. Refresh credits and pricing before starting checkout.
        </p>}
        {!status?.purchaseReadiness.ready && <TorqueShedCreditReadinessNotice readiness={status?.purchaseReadiness} finished={creditLoadFinished} platformAdmin={platformAdmin} buttonStyle={button}/>}

      </article>

      <div className="ts28-grid">
        <article style={cardStyle}>
          <h2 style={{ marginTop: 0 }}>Recent purchases</h2>
          {ledger?.purchases.slice(0, 10).map((item) => (
            <div key={item.id} className="ts28-row"><div><strong>{status?.packages.find((tokenPackage) => tokenPackage.key === item.packageKey)?.name ?? 'Diagnostic credit package'}</strong><small>{new Date(String(item.createdAt)).toLocaleString()}</small><details><summary>Technical details</summary><code>{String(item.packageKey)}</code></details></div><button type="button" style={{ ...button, minHeight: 34, padding: '6px 9px' }} disabled={Boolean(intent)||Boolean(busy)||returnLocked} onClick={() => void refreshPurchaseStatus(String(item.id))}>{String(item.status).replaceAll('_', ' ')}</button></div>
          ))}
          {!ledger && <p role="status" style={{ color: semantic.textMuted }}>{creditLoadFinished ? 'Purchase history is unavailable.' : 'Loading purchase history…'}</p>}
          {ledger && !ledger.purchases.length && <p style={{ color: semantic.textMuted }}>No credit purchases yet.</p>}
        </article>
        <article style={cardStyle}>
          <h2 style={{ marginTop: 0 }}>Credit activity</h2>
          {ledger?.entries.slice(0, 10).map((item) => (
            <div key={item.id} className="ts28-row"><div><strong>{String(item.entryType ?? item.type ?? 'credit activity').replaceAll('_', ' ')}</strong><small>{new Date(String(item.createdAt)).toLocaleString()}</small></div><span>{Number(item.units ?? item.amount ?? 0).toLocaleString()} credits</span></div>
          ))}
          {!ledger && <p role="status" style={{ color: semantic.textMuted }}>{creditLoadFinished ? 'Credit activity is unavailable.' : 'Loading credit activity…'}</p>}
          {ledger && !ledger.entries.length && <p style={{ color: semantic.textMuted }}>No usage or purchase activity yet.</p>}
        </article>
      </div>
    </section>
  );
}

function DiagnosticDetail({
  detail,tenant,actor,
  busy,
  canWrite,
  canManageTraining,
  mutate,
  refresh,
  showAssist,
  assistHref,
  creditsHref,
}: {
  detail: Record<string, any>;tenant:string;actor:string;
  busy: string;
  canWrite: boolean;
  canManageTraining: boolean;
  mutate: (
    name: string,
    operation: () => Promise<unknown>,
    form?: HTMLFormElement,
    refresh?: () => Promise<void>,
  ) => Promise<void>;
  refresh: () => Promise<void>;
  showAssist: boolean;
  assistHref: string;
  creditsHref: string;
}) {
  const diagnostic = detail.diagnostic as TorqueShedDiagnostic;
  return (
    <article
      style={{ ...cardStyle, borderColor: '#f59e0b66' }}
      data-testid="torqueshed-diagnostic-timeline"
      data-record-id={diagnostic.id}
    >
      <h2 style={{ marginTop: 0, color: semantic.text }}>{diagnostic.title}</h2>
      <p style={{ color: semantic.textMuted }}>{diagnostic.customerConcern}</p>
      {showAssist ? (
        <TorqueAssistPanel diagnostic={diagnostic} creditsHref={creditsHref} canWrite={canWrite} />
      ) : (
        <Link href={assistHref} style={{ ...button, textDecoration: 'none', marginBottom: space.md }}>
          <Bot size={16} /> Open Torque Assist for this diagnostic
        </Link>
      )}
      {!showAssist&&canWrite&&detail.diagnostic.ownerUserId===actor&&diagnostic.vehicleId&&<TorqueShedDiagnosticServicePlan key={diagnostic.id+':service-plan'} tenant={tenant} vehicle={diagnostic.vehicleId} diagnostic={diagnostic.id} version={diagnostic.version} actor={actor} disabled={!!busy}/>}
      {!showAssist&&<TorqueShedDiagnosticCloseout key={diagnostic.id+':'+diagnostic.version} diagnostic={diagnostic} tenant={tenant} canWrite={canWrite&&(detail.diagnostic.ownerUserId===actor||canManageTraining)} disabled={!!busy} refresh={refresh}/>}
      {!showAssist&&<TorqueShedCodeObservation key={diagnostic.id+':code-observation'} diagnostic={diagnostic} rows={Array.isArray(detail.codes)?detail.codes:[]} tenant={tenant} actor={actor} canWrite={canWrite&&(detail.diagnostic.ownerUserId===actor||canManageTraining)} disabled={!!busy} refresh={refresh}/>}
      {!showAssist&&<TorqueShedMeasurementBay key={diagnostic.id+':measurement-bay'} diagnostic={diagnostic} tenant={tenant} actor={actor} rows={Array.isArray(detail.entries)?detail.entries:[]} canWrite={canWrite&&(detail.diagnostic.ownerUserId===actor||canManageTraining)} disabled={!!busy} refresh={refresh}/>}
      <label style={label}>
        Workflow status
        <select
          value={diagnostic.status}
          onChange={(event) =>
            void mutate(
              'Diagnostic status',
              () =>
                moduleShellApi.torqueshed.updateDiagnostic(diagnostic.id, {
                  expectedVersion: diagnostic.version,
                  status: event.target.value,
                }),
              undefined,
              refresh,
            )
          }
          disabled={!canWrite || busy === 'Diagnostic status'}
          style={input}
        >
          {['open', 'testing', 'repairing', 'verified', 'resolved', 'archived'].map((status) => (
            <option key={status}>{status}</option>
          ))}
        </select>
      </label>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(280px,1fr))', gap: space.md, margin: `${space.lg}px 0` }}>
        <OutcomeWorkflowAction
          workflowKey="torqueshed.diagnostic_to_snapproof"
          aggregateId={diagnostic.id}
          sourceVersion={diagnostic.version}
          sourceDeepLink={`/modules/torqueshed/diagnostics/${diagnostic.id}`}
          title="Build a customer proof package"
          description="Carry this vehicle, concern, diagnostic observations, repair, and verification into a field-ready closeout report without typing the job twice."
          destinationLabel="SnapProofOS"
          actionLabel="Preview customer proof"
          confirmationText="Create a connected diagnostic job and draft report in SnapProofOS. This does not send anything to the customer."
          disabled={!canWrite}
          disabledReason={!canWrite ? 'You need diagnostic edit access to create a customer proof package.' : undefined}
          previewItems={[
            { label: 'Diagnostic job', detail: 'Vehicle and customer concern connected to the current session' },
            { label: 'Recorded observations', detail: 'Existing diagnostic entries copied as field evidence notes' },
            { label: 'Draft closeout report', detail: 'Ready for manager review, branding, and secure delivery' },
          ]}
          testId="torqueshed-build-customer-proof"
        />
        <OutcomeWorkflowAction
          workflowKey="torqueshed.diagnostic_to_faultlinelab"
          aggregateId={diagnostic.id}
          sourceVersion={diagnostic.version}
          sourceDeepLink={`/modules/torqueshed/diagnostics/${diagnostic.id}`}
          title="Teach the team from this diagnosis"
          description="Turn the finished diagnostic path into a practice draft with common identifiers masked, ready for a trainer's full privacy and accuracy review."
          destinationLabel="FaultlineLab"
          actionLabel="Preview training draft"
          payload={{ authorApproved: true, privacyReviewed: true }}
          disabled={!canManageTraining || !['verified', 'resolved'].includes(diagnostic.status)}
          disabledReason={!canManageTraining
            ? 'An organization owner or administrator must approve this training draft.'
            : !['verified', 'resolved'].includes(diagnostic.status)
              ? 'Verify or resolve the diagnosis before turning it into team training.'
              : undefined}
          confirmationText="Create an unpublished authoring draft in FaultlineLab with common identifiers masked. I have reviewed this diagnostic for customer-sensitive information; a trainer must still complete a full privacy and accuracy review before publication."
          previewItems={[
            { label: 'Masked practice scenario', detail: 'Concern, symptoms, tests, and resolution become a draft with common identifiers masked' },
            { label: 'Trainer review step', detail: 'The draft remains unpublished until an author validates the cause and learning path' },
          ]}
          testId="torqueshed-create-training-draft"
        />
      </div>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))',
          gap: space.sm,
          marginTop: space.md,
        }}
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const data = new FormData(form);
            void mutate(
              'Trouble code',
              () =>
                moduleShellApi.torqueshed.addTroubleCode(diagnostic.id, {
                  code: data.get('code'),
                  description: data.get('description'),
                  freezeFrame: { note: data.get('freezeFrame') },
                }),
              form,
              refresh,
            );
          }}
          style={{ display: 'grid', gap: 7 }}
        >
          <strong style={{ color: semantic.text }}>Trouble code</strong>
          <input name="code" required aria-label="Diagnostic trouble code" placeholder="P0171" style={input} />
          <input name="description" aria-label="Trouble code description" placeholder="Description" style={input} />
          <input name="freezeFrame" aria-label="Freeze-frame note" placeholder="Freeze-frame note" style={input} />
          <button type="submit" disabled={!canWrite} style={button}>
            <Plus size={15} />
            Add code
          </button>
        </form>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const data = new FormData(form);
            void mutate(
              'Diagnostic evidence',
              () =>
                moduleShellApi.torqueshed.addDiagnosticEntry(
                  diagnostic.id,
                  {
                    kind: data.get('kind'),
                    title: data.get('title'),
                    valueText: data.get('valueText'),
                    valueNumeric: number(data.get('valueNumeric')),
                    unit: data.get('unit'),
                    referenceMin: number(data.get('referenceMin')),
                    referenceMax: number(data.get('referenceMax')),
                    outcome: data.get('outcome'),
                  },
                  key('entry'),
                ),
              form,
              refresh,
            );
          }}
          style={{ display: 'grid', gap: 7 }}
        >
          <strong style={{ color: semantic.text }}>Timeline evidence</strong>
          <select name="kind" aria-label="Evidence kind" style={input}>
            {[
              'symptom',
              'condition',
              'inspection',
              'test',
              'measurement',
              'hypothesis',
              'confirmed_cause',
              'repair',
              'verification',
              'resolution',
            ].map((kind) => (
              <option key={kind} value={kind}>
                {kind.replaceAll('_', ' ')}
              </option>
            ))}
          </select>
          <input name="title" required aria-label="Evidence title" placeholder="Fuel pressure under load" style={input} />
          <input name="valueText" aria-label="Evidence observation or result" placeholder="Observation or result" style={input} />
          <div style={{ display: 'flex', gap: 6 }}>
            <input name="valueNumeric" type="number" step="any" aria-label="Evidence numeric value" placeholder="Value" style={input} />
            <input name="unit" aria-label="Evidence unit" placeholder="Unit" style={input} />
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <input name="referenceMin" type="number" step="any" aria-label="Reference minimum" placeholder="Min" style={input} />
            <input name="referenceMax" type="number" step="any" aria-label="Reference maximum" placeholder="Max" style={input} />
          </div>
          <input name="outcome" aria-label="Evidence outcome" placeholder="Outcome" style={input} />
          <button type="submit" disabled={!canWrite} style={button}>
            <Plus size={15} />
            Add evidence
          </button>
        </form>
      </div>
      <h3 style={{ color: semantic.text }}>Complete timeline</h3>
      {detail.timeline.map((row: any) => (
        <div
          key={`${row.timelineType}-${row.id}`}
          style={{
            borderTop: `1px solid ${semantic.border}`,
            padding: '9px 0',
            color: semantic.text,
          }}
        >
          <strong>
            {row.timelineType === 'trouble_code' ? row.code : row.title || row.originalName}
          </strong>
          <div style={{ fontSize: fontSize.sm, color: semantic.textMuted }}>
            {row.valueText ?? row.description ?? row.outcome ?? row.scanStatus ?? ''} ·{' '}
            {new Date(row.timelineAt).toLocaleString()}
          </div>
        </div>
      ))}
      {!detail.timeline.length && (
        <p style={{ color: semantic.textMuted }}>No evidence has been recorded yet.</p>
      )}
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const file = new FormData(form).get('file') as File;
          if (!file?.size) return;
          const bytes = new Uint8Array(await file.arrayBuffer());
          let binary = '';
          for (let i = 0; i < bytes.length; i += 32768)
            binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
          void mutate(
            'Diagnostic attachment',
            () =>
              moduleShellApi.torqueshed.uploadAttachment('diagnostics', diagnostic.id, {
                originalName: file.name,
                declaredMimeType: file.type,
                contentBase64: btoa(binary),
              }),
            form,
            refresh,
          );
        }}
        style={{
          display: 'flex',
          gap: 8,
          alignItems: 'center',
          marginTop: space.md,
          flexWrap: 'wrap',
        }}
      >
        <input
          name="file"
          type="file"
          aria-label="Attach diagnostic evidence"
          accept="image/png,image/jpeg,application/pdf,text/plain,text/csv,application/json"
          required
          style={{ color: semantic.textMuted }}
        />
        <button type="submit" disabled={!canWrite} style={button}>
          <FileUp size={15} />
          Attach evidence
        </button>
      </form>
    </article>
  );
}

function TorqueAssistPanel({ diagnostic, creditsHref, canWrite }: { diagnostic: TorqueShedDiagnostic; creditsHref: string; canWrite: boolean }) {
  const [status, setStatus] = useState<TorqueAssistStatus | null>(null);
  const [context, setContext] = useState<Record<string, any> | null>(null);
  const [history, setHistory] = useState<Array<Record<string, any>>>([]);
  const [ledger, setLedger] = useState<{
    balance: number;
    ledgerBalance: number;
    reservedUnits: number;
    availableBalance: number;
    entries: Array<Record<string, any>>;
    purchases: Array<Record<string, any>>;
  } | null>(null);
  const [response, setResponse] = useState<TorqueAssistResponse | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [activeRequestKey, setActiveRequestKey] = useState('');
  const [busy, setBusy] = useState('');
  const [assistError, setAssistError] = useState<TorqueErrorPresentation | null>(null);
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    const settled = await Promise.allSettled([
      moduleShellApi.torqueshed.getTorqueAssistStatus(),
      moduleShellApi.torqueshed.getTorqueAssistContext(diagnostic.id),
      moduleShellApi.torqueshed.getTorqueAssistHistory(diagnostic.id),
      moduleShellApi.torqueshed.getTokenLedger(),
    ] as const);
    if (settled[0].status === 'fulfilled') setStatus(settled[0].value);
    if (settled[1].status === 'fulfilled') setContext(settled[1].value);
    if (settled[2].status === 'fulfilled') setHistory(settled[2].value.requests);
    if (settled[3].status === 'fulfilled') setLedger(settled[3].value);
    const failure = settled.find((entry) => entry.status === 'rejected');
    if (failure?.status === 'rejected') setAssistError(translateTorqueShedError(failure.reason));
  }, [diagnostic.id]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    try {
      const saved = window.sessionStorage.getItem(`torqueshed:checkout-form:${diagnostic.id}`);
      if (saved) {
        const parsed = JSON.parse(saved) as Record<string, unknown>;
        setAnswers(Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string')));
      }
    } catch {
      // Session-scoped form recovery is optional; persistent diagnostic data
      // remains authoritative when storage is unavailable.
    }
  }, [diagnostic.id]);

  useEffect(() => {
    try {
      if (Object.keys(answers).length > 0) {
        window.sessionStorage.setItem(`torqueshed:checkout-form:${diagnostic.id}`, JSON.stringify(answers));
      }
    } catch {
      // Form recovery is best effort and never carries authority.
    }
  }, [answers, diagnostic.id]);

  const result = (response?.result ??
    history[0]?.responseJson ??
    null) as TorqueAssistResult | null;
  const providerDisabled = !status || status.provider.state === 'disabled';
  const availableUnits = ledger?.availableBalance ?? status?.availableBalance ?? 0;
  const estimatedUnits = Number(context?.estimatedUnits ?? 0);
  const clearlyInsufficient = estimatedUnits > 0 && availableUnits < estimatedUnits;
  const assistUnavailable = providerDisabled || !context || clearlyInsufficient;

  async function runAssist() {
    if (!canWrite) return;
    const requestKey = activeRequestKey || key('torque-assist');
    if (!activeRequestKey) setActiveRequestKey(requestKey);
    setBusy('assist');
    setAssistError(null);
    setNotice('');
    try {
      const followUpAnswers = (result?.followUpQuestions ?? [])
        .map((question) => ({ question, answer: answers[question]?.trim() ?? '' }))
        .filter((item) => item.answer);
      const next = await moduleShellApi.torqueshed.runTorqueAssist(
        { diagnosticSessionId: diagnostic.id, followUpAnswers },
        requestKey,
      );
      setResponse(next);
      setActiveRequestKey('');
      setAnswers({});
      try { window.sessionStorage.removeItem(`torqueshed:checkout-form:${diagnostic.id}`); } catch {}
      setNotice(
        next.replayed
          ? 'Your previous result was restored; you were not charged again.'
          : `Diagnostic plan created. ${next.actualUnits.toLocaleString()} credits used; ${next.remainingBalance.toLocaleString()} credits remain.`,
      );
      await load();
    } catch (next) {
      setAssistError(translateTorqueShedError(next));
    } finally {
      setBusy('');
    }
  }

  return (
    <section
      data-testid="torqueshed-torque-assist"
      style={{
        border: `1px solid ${semantic.border}`,
        borderRadius: radius.md,
        padding: space.md,
        margin: `${space.md}px 0`,
        background: '#f59e0b0b',
        display: 'grid',
        gap: space.md,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h3
            style={{
              margin: 0,
              color: semantic.text,
              display: 'flex',
              gap: 8,
              alignItems: 'center',
            }}
          >
            <Bot size={19} /> Torque Assist
          </h3>
          <p style={{ color: semantic.textMuted, margin: '5px 0 0' }}>
            Uses the evidence you record to suggest the next safest tests. Always verify the fault before replacing parts.
          </p>
        </div>
        <div style={{ color: semantic.text, textAlign: 'right' }}>
          <strong style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <Coins size={17} /> {availableUnits.toLocaleString()} units available
          </strong>
          <span style={{ color: semantic.textMuted, fontSize: fontSize.sm }}>
            {(ledger?.ledgerBalance ?? status?.ledgerBalance ?? status?.balance ?? 0).toLocaleString()} total units
            {' · '}{(ledger?.reservedUnits ?? status?.reservedUnits ?? 0).toLocaleString()} reserved
          </span>
        </div>
      </div>

      {providerDisabled && (
        <div style={{ color: semantic.accentDanger, display: 'flex', gap: 8 }}>
          <AlertTriangle size={18} /> Torque Assist is unavailable until an administrator connects the AI service.
        </div>
      )}
      {status?.provider.state === 'test' && (
        <div style={{ color: semantic.accentWarning }}>
          Preview analysis mode is active. Verify every diagnostic recommendation before starting a repair.
        </div>
      )}
      {assistError && (
        <div data-testid="torque-assist-error" data-error-code={assistError.code} style={{ ...cardStyle, borderColor: semantic.accentDanger, color: semantic.accentDanger, padding: 10 }}>
          <strong>{assistError.message}</strong>
          {assistError.noCreditsConsumed && <div>No credits were consumed for this failed request.</div>}
          <div style={{ color: semantic.textMuted }}>{assistError.administratorAction}</div>
          {(assistError.correlationId || assistError.requestId) && (
            <div style={{ color: semantic.textMuted, fontSize: fontSize.sm }}>
              Support reference: {assistError.correlationId ?? assistError.requestId}
            </div>
          )}
        </div>
      )}
      {notice && <div style={{ color: semantic.accentSuccess }}>{notice}</div>}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit,minmax(190px,1fr))',
          gap: 8,
          color: semantic.text,
        }}
      >
        <div style={{ ...cardStyle, padding: 10 }}>
          <strong>Vehicle context</strong>
          <div style={{ color: semantic.textMuted, fontSize: fontSize.sm }}>
            {context?.vehicle?.nickname ||
              `${context?.vehicle?.year ?? ''} ${context?.vehicle?.make ?? ''} ${context?.vehicle?.model ?? ''}`}
          </div>
        </div>
        <div style={{ ...cardStyle, padding: 10 }}>
          <strong>Evidence</strong>
          <div style={{ color: semantic.textMuted, fontSize: fontSize.sm }}>
            {context?.codeCount ?? 0} codes · {context?.evidenceCount ?? 0} timeline entries ·{' '}
            {context?.priorServiceCount ?? 0} service records
          </div>
        </div>
        <div style={{ ...cardStyle, padding: 10 }}>
          <strong>Maximum reservation</strong>
          <div style={{ color: semantic.textMuted, fontSize: fontSize.sm }}>
            {(context?.estimatedUnits ?? 0).toLocaleString()} units ·{' '}
            {(context?.contextCharacters ?? 0).toLocaleString()} context characters
          </div>
        </div>
      </div>

      {result?.status === 'follow_up_required' && (
        <div style={{ display: 'grid', gap: 8 }}>
          <strong style={{ color: semantic.text }}>Targeted follow-up</strong>
          {result.followUpQuestions.map((question) => (
            <label key={question} style={label}>
              {question}
              <textarea
                rows={2}
                value={answers[question] ?? ''}
                onChange={(event) =>
                  setAnswers((current) => ({ ...current, [question]: event.target.value }))
                }
                style={input}
              />
            </label>
          ))}
        </div>
      )}

      <button
        type="button"
        onClick={() => void runAssist()}
        disabled={!canWrite || assistUnavailable || busy === 'assist'}
        style={{ ...button, opacity: !canWrite || assistUnavailable || busy === 'assist' ? 0.55 : 1 }}
      >
        <Activity size={16} />
        {busy === 'assist'
          ? 'Analyzing safely…'
          : activeRequestKey
            ? 'Retry without another charge'
            : result?.status === 'follow_up_required'
              ? 'Answer follow-up questions'
              : clearlyInsufficient
                ? 'More credits required'
                : 'Generate diagnostic plan'}
      </button>

      {result && (
        <div style={{ display: 'grid', gap: space.md, color: semantic.text }}>
          <div>
            <strong>Summary</strong>
            <p style={{ color: semantic.textMuted }}>{result.summary}</p>
          </div>
          <div>
            <strong>What we know and what we are assuming</strong>
            <ul>
              {result.facts.map((fact, index) => (
                <li key={`${fact.source}-${index}`}>
                  <em>{fact.source.replace('_', ' ')}:</em> {fact.statement}
                </li>
              ))}
              {result.assumptions.map((assumption, index) => (
                <li key={`assumption-${index}`}>
                  <em>assumption:</em> {assumption}
                </li>
              ))}
            </ul>
          </div>
          {!!result.hypotheses.length && (
            <div>
              <strong>Most likely causes</strong>
              {result.hypotheses.map((hypothesis) => (
                <div
                  key={hypothesis.rank}
                  style={{ borderTop: `1px solid ${semantic.border}`, padding: '8px 0' }}
                >
                  #{hypothesis.rank} · {hypothesis.confidence} confidence · {hypothesis.description}
                  <div style={{ color: semantic.textMuted, fontSize: fontSize.sm }}>
                    Why it fits: {hypothesis.supportingEvidence.join('; ') || 'None recorded'} ·
                    What conflicts: {hypothesis.contradictingEvidence.join('; ') || 'None recorded'}
                  </div>
                </div>
              ))}
            </div>
          )}
          <div>
            <strong>Safety warnings</strong>
            {result.safetyWarnings.map((warning) => (
              <div key={warning.category} style={{ color: semantic.accentWarning, marginTop: 6 }}>
                <AlertTriangle size={14} style={{ verticalAlign: 'middle' }} /> {warning.category}:{' '}
                {warning.warning} {warning.escalation}
              </div>
            ))}
          </div>
          {!!result.recommendedTests.length && (
            <div>
              <strong>Recommended tests</strong>
              {result.recommendedTests.map((test) => (
                <div
                  key={test.priority}
                  style={{ borderTop: `1px solid ${semantic.border}`, padding: '8px 0' }}
                >
                  <strong>
                    {test.priority}. {test.title}
                  </strong>
                  <div style={{ color: semantic.textMuted }}>{test.rationale}</div>
                  <div>{test.procedure}</div>
                  <div style={{ color: semantic.accentWarning, fontSize: fontSize.sm }}>
                    Stop: {test.stopConditions.join('; ')}
                  </div>
                </div>
              ))}
            </div>
          )}
          <div style={{ color: semantic.textMuted, fontSize: fontSize.sm }}>
            {result.disclaimer}
            <br />
            Estimated use{' '}
            {(response?.estimatedUnits ?? history[0]?.estimatedUnits ?? 0).toLocaleString()} credits ·
            used {(response?.actualUnits ?? history[0]?.actualUnits ?? 0).toLocaleString()} credits
          </div>
        </div>
      )}

      {!canWrite && <div role="status" style={{ color: '#fde68a' }}>Read-only access lets you review prior analysis. New analysis and credit purchases are disabled.</div>}
      <Link href={creditsHref} style={{ color: '#fbbf24', fontWeight: 800 }}>
        Buy credits and review usage
      </Link>
    </section>
  );
}
