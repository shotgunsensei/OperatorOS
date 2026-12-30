'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import React, { useCallback, useMemo } from 'react';
import { Activity, BriefcaseBusiness, Camera, ClipboardCheck, Download, ExternalLink, FileText, Grid2X2, LifeBuoy, UserRound } from 'lucide-react';
import { useAuth } from '@/components/AuthProvider';
import { ModuleApplicationShell } from '@/components/module-application-shell';
import { useTenant } from '@/components/TenantProvider';
import { useModuleAccessLevel } from '@/components/ModuleAccessContext';
import { getActiveTenantId } from '@/lib/auth';
import { buildOperatorOSHelpUrl, DEFAULT_OPERATOROS_NAVIGATION_URLS } from '../../../../../packages/modules/navigation.js';
import { SNAPPROOF_NAVIGATION, SNAPPROOF_THEME, resolveSnapProofRoute } from './SnapProofRoute.contract';

interface SnapProofShellProps { baseUrl?: string; routePath?: string }

function RouteLoading() {
  return <section className="snapproof-route-state" aria-busy="true"><Activity size={18} />Loading this SnapProofOS route…</section>;
}

const SnapProofWorkspace = dynamic(() => import('./SnapProofWorkspace'), { loading: RouteLoading });

export default function SnapProofShell({ routePath }: SnapProofShellProps) {
  const pathname = usePathname();
  const { user, loading: authLoading } = useAuth();
  const { activeTenant, activeRole, loading: tenantLoading } = useTenant();
  const tenantId = activeTenant?.id ?? user?.currentTenantId ?? getActiveTenantId();
  const route = resolveSnapProofRoute(routePath || pathname);
  const sourceRouted = pathname.startsWith('/app/') || pathname.startsWith('/modules/');
  const hrefFor = useCallback(
    (path: string) => sourceRouted ? `/modules/snapproofos${path === '/' ? '/dashboard' : path}` : path,
    [sourceRouted],
  );
  const navigation = useMemo(() => SNAPPROOF_NAVIGATION.map(group => ({
    ...group,
    items: group.items.map(item => ({ ...item, canonicalPath: hrefFor(item.canonicalPath) })),
  })), [hrefFor]);
  const platformAdmin = user?.platformRole === 'super_admin';
  const moduleAccessLevel = useModuleAccessLevel();
  const canWriteModule = platformAdmin || (activeRole !== 'viewer' && (moduleAccessLevel
    ? moduleAccessLevel === 'user' || moduleAccessLevel === 'manager'
    : Boolean(activeRole)));
  const canManageModule = canWriteModule && (platformAdmin || activeRole === 'owner' || activeRole === 'admin');
  const roleLabel = platformAdmin
    ? 'Platform administrator'
    : !canWriteModule
      ? 'Read-only access'
      : activeRole === 'owner'
        ? 'Organization owner'
        : activeRole === 'admin'
          ? 'Organization administrator'
          : moduleAccessLevel === 'manager'
            ? 'Proof manager'
            : 'Field operator';
  const pageAction = route.area === 'jobs'
    ? null
    : route.area === 'settings' && platformAdmin
      ? <Link className="snapproof-action" href={`${DEFAULT_OPERATOROS_NAVIGATION_URLS.appsUrl}app/platform/modules/snapproofos`}><ExternalLink size={15} />Platform settings</Link>
      : <Link className="snapproof-action" href={hrefFor('/jobs')}><BriefcaseBusiness size={15} />Open jobs</Link>;

  return (
    <>
    {/* Keep shell sizing stable during auth and organization loading. */}
    <style>{routeCss}</style>
    <ModuleApplicationShell
      moduleId="snapproofos"
      moduleName="SnapProofOS"
      theme={SNAPPROOF_THEME}
      currentPath={hrefFor(route.canonicalPath)}
      navigation={navigation}
      brand={<Link href={hrefFor('/')} className="snapproof-brand"><img width="38" height="38" src="/app-brand/snapproofos-mark.svg" alt="" /><strong>SnapProofOS</strong></Link>}
      organization={{ label: 'Organization', value: activeTenant?.name ?? (tenantId ? 'Selected organization' : 'No organization selected'), testId: 'snapproofos-tenant-badge' }}
      accessContext={{ label: 'Access', value: roleLabel, testId: 'snapproofos-role-badge' }}
      utilityActions={[
        { label: 'My Apps', href: DEFAULT_OPERATOROS_NAVIGATION_URLS.appsUrl, icon: Grid2X2, testId: 'snapproofos-return-command-center' },
        { label: 'Profile', href: DEFAULT_OPERATOROS_NAVIGATION_URLS.profileUrl, icon: UserRound, testId: 'snapproofos-profile' },
        { label: 'Help', href: buildOperatorOSHelpUrl({ module: 'snapproofos', page: route.canonicalPath }), icon: LifeBuoy, testId: 'snapproofos-help' },
      ]}
      page={{ eyebrow: route.eyebrow, title: route.title, subtitle: route.subtitle, actions: pageAction, detailLabel: route.recordId }}
      state={authLoading || tenantLoading ? 'loading' : !tenantId ? 'empty' : 'ready'}
      stateMessage={!tenantId ? 'Choose an organization in My Apps before opening its field-proof work.' : undefined}
      pageHeaderTestId="snapproofos-module-header"
      mobileNavigation="drawer"
      testId="snapproofos-module-shell"
      dataAttributes={{ 'data-snapproofos-route': route.area }}
    >
      {tenantId && <nav aria-label="Field proof workflow" className="snapproof-quick-workflow">
        {[
          { path: '/jobs', area: 'jobs', label: 'Plan job', icon: BriefcaseBusiness },
          { path: '/capture', area: 'capture', label: 'Capture proof', icon: Camera },
          { path: '/review', area: 'review', label: 'Check evidence', icon: ClipboardCheck },
          { path: '/reports', area: 'reports', label: 'Prepare report', icon: FileText },
          { path: '/exports', area: 'exports', label: 'Get exports', icon: Download },
        ].map(({ path, area, label, icon: Icon }, index) => <Link key={area} href={hrefFor(path)} aria-current={route.area === area ? 'page' : undefined} className="snapproof-quick-step"><Icon size={17} aria-hidden="true"/><span><small>0{index+1}</small>{label}</span></Link>)}
      </nav>}
      {tenantId && <SnapProofWorkspace key={`${tenantId}-${route.area}-${route.recordId ?? ''}`} view={route.area} recordId={route.recordId} tenantKey={tenantId} hrefFor={hrefFor} canWrite={canWriteModule} canManage={canManageModule} />}
    </ModuleApplicationShell>
    </>
  );
}

const routeCss = `
  [data-testid="snapproofos-module-shell"] { box-sizing:border-box; width:100%; min-width:0; color-scheme:dark; }
  [data-testid="snapproofos-module-shell"] *,[data-testid="snapproofos-module-shell"] *:before,[data-testid="snapproofos-module-shell"] *:after { box-sizing:border-box; min-width:0; }
  [data-testid="snapproofos-module-shell"]:before { content:""; position:fixed; inset:0; pointer-events:none; z-index:-1; background:radial-gradient(circle at 12% -5%,rgba(239,68,68,.17),transparent 31rem),radial-gradient(circle at 92% 8%,rgba(45,212,191,.07),transparent 28rem); }
  .snapproof-brand { display:flex; align-items:center; gap:10px; color:#f5f7fa; text-decoration:none; }
  .snapproof-brand img { display:block; flex-shrink:0; width:38px; height:38px; border-radius:9px; }
  .snapproof-action { display:inline-flex; align-items:center; gap:7px; border:1px solid #71313a; border-radius:7px; background:#3a1115; color:#fff1f2; padding:9px 12px; text-decoration:none; font-weight:800; }
  .snapproof-route-state { min-height:180px; display:flex; align-items:center; justify-content:center; gap:9px; border:1px solid #3b414b; border-radius:10px; background:#14171c; color:#a8adb7; }
  .snapproof-quick-workflow {display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:6px;padding:6px;background:#10151b;border:1px solid #344452;border-radius:12px;margin-bottom:14px;}
  .snapproof-quick-step {display:flex;align-items:center;justify-content:center;gap:8px;min-height:48px;padding:6px 8px;color:#c9d4df;text-decoration:none;border:1px solid transparent;border-radius:7px;font-weight:700;font-size:12px;}
  .snapproof-quick-step svg {flex-shrink:0;color:#89abae;}
  .snapproof-quick-step span{display:grid;gap:2px;line-height:1.15;}
  .snapproof-quick-step small{color:#8ba6b3;font:10px ui-monospace,monospace}
  .snapproof-quick-step[aria-current=page]{background:#193634;border-color:#477c75;color:#e5fff5;}
  .snapproof-quick-step[aria-current=page] svg{color:#76e1b9;}
  .snapproof-quick-step:hover{background:#202d35}
  .snapproof-quick-step:focus-visible,.snapproof-hero-action:focus-visible{outline:2px solid #5eead4;outline-offset:2px}
  .snapproof-field-hero{position:relative;display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,1fr);overflow:hidden;min-height:194px;isolation:isolate;background:#11191f;border:1px solid #344552;border-radius:14px;margin-bottom:18px;}
  .snapproof-field-hero-copy{display:grid;align-content:center;gap:10px;padding:24px;z-index:1;}
  .snapproof-field-hero-copy h2{margin:0;font-size:clamp(22px,3vw,34px);line-height:1.12;color:#f5f8fb;letter-spacing:-.025em;}
  .snapproof-field-hero-copy p{margin:0;color:#bbc9d1;font-size:14px;max-width:38ch;line-height:1.5;}
  .snapproof-field-hero .snapproof-hero-image{width:100%;height:100%;object-fit:cover;object-position:38% 50%;min-height:194px;max-height:245px;}
  .snapproof-hero-kicker{letter-spacing:.13em;color:#82dfbf;font-size:11px;font-weight:800;text-transform:uppercase;}
  .snapproof-hero-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:3px}
  .snapproof-hero-action{display:inline-flex;gap:7px;align-items:center;justify-content:center;text-decoration:none;color:#fff;background:#b91c1c;border:1px solid #ef6767;border-radius:7px;font-weight:800;font-size:13px;padding:10px 13px;min-height:44px;}
  .snapproof-hero-secondary{color:#d8e8ed;background:#26363d;border-color:#50616a;}
  .snapproof-field-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin-bottom:14px;}
  .snapproof-field-kpi{border:1px solid #344452;border-radius:9px;padding:12px;background:#182329;display:grid;gap:6px;min-width:0;}
  .snapproof-field-kpi strong{font-size:24px;color:#eaf7f6;line-height:1.1;font-variant-numeric:tabular-nums}
  .snapproof-field-kpi span{font-size:12px;color:#aabfc8;}
  .snapproof-review-desk{border:1px solid #45666c;border-radius:12px;background:linear-gradient(140deg,#18272e,#15191e 60%);padding:16px;margin-bottom:16px;display:grid;gap:12px;}
  .snapproof-review-desk-header{display:grid;grid-template-columns:auto minmax(0,1fr);gap:12px;align-items:center;}
  .snapproof-review-desk-icon{display:grid;place-items:center;color:#82dfbf;background:#223d3c;border:1px solid #456c65;border-radius:9px;width:46px;height:46px}
  .snapproof-review-desk-header h3{margin:0;font-size:19px;line-height:1.25;}
  .snapproof-review-desk p{margin:0;color:#b7c6cc;line-height:1.5;}
  .snapproof-review-record{display:grid;gap:8px;padding:12px;border-radius:9px;background:#11191f;border:1px solid #354750;}
  .snapproof-review-record[data-selected=true]{border-color:#73c5aa;}
  .snapproof-review-record h4{margin:0;font-size:17px;}
  .snapproof-review-badge{display:inline-flex;align-items:center;gap:6px;justify-self:start;border:1px solid #947344;color:#ffd58a;background:#382b1b;font-size:11px;font-weight:800;border-radius:99px;padding:4px 9px;}
  .snapproof-review-actions{display:flex;flex-wrap:wrap;gap:8px;}
  .snapproof-review-actions button{min-height:44px;}
  .snapproof-capture-tip{display:grid;grid-template-columns:minmax(0,1fr) 112px;gap:12px;align-items:center;background:#172329;border:1px solid #36505a;border-radius:11px;padding:12px;margin-bottom:14px;}
  .snapproof-capture-tip img{width:100%;height:72px;object-fit:cover;border-radius:7px;}
  .snapproof-capture-tip strong{display:block;color:#e4f4f0;}
  .snapproof-capture-tip p{margin:4px 0 0;color:#abc1c8;font-size:13px;line-height:1.35;}
  @media(max-width:650px){
   .snapproof-action{width:100%;justify-content:center}
   .snapproof-quick-workflow{grid-template-columns:repeat(5,minmax(0,1fr));gap:3px;padding:4px;}
   .snapproof-quick-step{flex-direction:column;gap:4px;text-align:center;padding:6px 2px;font-size:10px;min-height:59px;}
   .snapproof-quick-step span{display:block;line-height:1.12;}
   .snapproof-quick-step small{display:none}
   .snapproof-field-hero{grid-template-columns:minmax(0,1fr);min-height:0}
   .snapproof-field-hero-copy{padding:15px;gap:7px;}
   .snapproof-field-hero .snapproof-hero-image{min-height:0;height:100px;object-position:50% 50%;grid-row:1}
   .snapproof-field-kpis{grid-template-columns:repeat(2,minmax(0,1fr));}
   .snapproof-field-kpi{padding:10px}
   .snapproof-review-desk{padding:12px;}
   .snapproof-review-actions button{flex:1 1 100%;}
   .snapproof-capture-tip{grid-template-columns:minmax(0,1fr) 77px;gap:8px;padding:10px}
   .snapproof-capture-tip img{height:62px}
  }
`;
