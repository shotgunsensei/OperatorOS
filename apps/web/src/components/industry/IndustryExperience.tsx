'use client';

import { Component, lazy, Suspense, useEffect, useRef, useState, type ComponentType, type CSSProperties, type ReactNode } from 'react';
import { useTenant } from '@/components/TenantProvider';
import { useModuleAccessLevel } from '@/components/ModuleAccessContext';
import AppLogo from '@/components/AppLogo';
import { Maximize2, Minimize2 } from 'lucide-react';
import type { IndustrySlug } from '@/lib/auth';
import { APP_IDENTITIES } from '@/lib/app-logos';
import styles from './industry-experience.module.css';

// Load only the selected, authorized industry desk. The common shell and skip link
// remain available while its chunk downloads; another industry is never requested here.
const ChurchOperations=lazy(()=>import('./ChurchOperations'));
const ConstructionOperations=lazy(()=>import('./ConstructionOperations'));
const ConsignmentOperations=lazy(()=>import('./ConsignmentOperations'));
const FoodTruckOperations=lazy(()=>import('./FoodTruckOperations'));
const PropertyWorkspaceEntry=lazy(()=>import('./PropertyPrivateCases').then(module=>({default:module.PropertyWorkspaceEntry})));
const PetServiceOperations=lazy(()=>import('./PetServiceOperations'));

class IndustryDeskBoundary extends Component<{children:ReactNode;name:string},{unavailable:boolean}>{
  state={unavailable:false};
  static getDerivedStateFromError(){return {unavailable:true};}
  render(){
    return this.state.unavailable?<div role="alert">
      <p>{this.props.name} could not open its work area.</p>
      <button type="button" onClick={()=>window.location.reload()}>Reload this workspace</button>
    </div>:this.props.children;
  }
}

const identities = {
  'church-ops': { name: 'Church Ops', title: 'Ready for the next service', detail: 'Plan the service, cover open roles, and hand off to the next team.' },
  consignment: { name: 'Consignment', title: 'From rack to settlement', detail: 'Follow an item from your sales floor to its consignor’s payout.' },
  'permit-warranty': { name: 'Permit & Warranty', title: 'Get the job to sign-off', detail: 'Track permits, inspection results, and the work that stands between a project and closeout.' },
  'food-truck-ops': { name: 'Food Truck Ops', title: 'Make the next stop run smoothly', detail: 'Bring the stop schedule, prep list, and service closeout onto one run sheet.' },
  'hoa-property-management': { name: 'HOA & Small Property', title: 'Keep each property moving', detail: 'Find the unit, assign the repair, and follow the work through acceptance.' },
  'pet-service-manager': { name: 'Pet Service Manager', title: 'Know who’s coming next', detail: 'Keep each household’s care notes with its pets, from booking to pickup.' },
} satisfies Record<IndustrySlug, { name: string; title: string; detail: string }>;

const workspaces = {
  'church-ops': ChurchOperations, consignment: ConsignmentOperations, 'permit-warranty': ConstructionOperations,
  'food-truck-ops': FoodTruckOperations, 'hoa-property-management': PropertyWorkspaceEntry, 'pet-service-manager': PetServiceOperations,
};

export function isIndustryOperationsSlug(slug: string): slug is IndustrySlug {
  return Object.hasOwn(identities, slug);
}

export default function IndustryExperience({ slug, Legacy, baseUrl, routePath }: {
  slug: IndustrySlug; Legacy: ComponentType<{ baseUrl?: string; routePath?: string }>; baseUrl?: string; routePath?: string;
}) {
  const { activeTenant } = useTenant();
  const access = useModuleAccessLevel();
  if (!activeTenant || !access || access === 'none') return <p role="status">This workspace is not available for this organization.</p>;
  return <Experience key={slug + ':' + activeTenant.id} slug={slug} Legacy={Legacy} tenantId={activeTenant.id}
    canWrite={access === 'manager' || access === 'user'} baseUrl={baseUrl} routePath={routePath} />;
}

function Experience({ slug, Legacy, tenantId, canWrite, baseUrl, routePath }: {
  slug: IndustrySlug; Legacy: ComponentType<{ baseUrl?: string; routePath?: string }>; tenantId: string;
  canWrite: boolean; baseUrl?: string; routePath?: string;
}) {
  const workArea = useRef<HTMLDivElement>(null);
  const [showEarlierRecords, setShowEarlierRecords] = useState(false);
  const [compact, setCompact] = useState(false);
  // Presentation-only preference: no tenant, customer, work item or access state is stored.
  const layoutKey = 'operatoros.industry.layout.' + slug;
  useEffect(() => {
    try { setCompact(window.localStorage.getItem(layoutKey) === 'compact'); }
    catch { /* Layout remains usable if browser storage is blocked. */ }
  }, [layoutKey]);
  function toggleCompact() {
    const next = !compact;
    setCompact(next);
    try { window.localStorage.setItem(layoutKey, next ? 'compact' : 'full'); }
    catch { /* The current tab still honors the explicit choice. */ }
  }
  const { name, title, detail } = identities[slug];
  const Workspace = workspaces[slug];
  const brand = APP_IDENTITIES[slug];
  const palette = { '--industry-accent': brand.accent, '--industry-canvas': brand.canvas,
    '--industry-secondary': brand.secondary, '--industry-face': brand.displayFont } as CSSProperties;
  return <main className={styles.workspace} style={palette} data-industry={slug} data-layout={compact ? 'compact' : 'full'}>
    <header className={styles.masthead}>
      <div className={styles.copy}>
        <div className={styles.headerControls}>
          <div className={styles.identity}><AppLogo name={name} slug={slug} size={30}/><span>{name}</span></div>
          <button type="button" className={styles.layoutToggle} onClick={toggleCompact} aria-pressed={compact} aria-label="Compact work area">
            {compact ? <Maximize2 aria-hidden="true" size={16}/> : <Minimize2 aria-hidden="true" size={16}/>}
            <span>{compact ? 'Full header' : 'Compact view'}</span>
          </button>
        </div>
        <h1>{title}</h1>
        <p>{detail}</p>
      </div>
      <div className={styles.print} aria-hidden="true">
        {/* Local editorial art with deliberately different direction for each trade. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={brand.hero} alt="" width={768} height={432} decoding="async"/>
      </div>
      <a className={styles.skip} href="#industry-desk" onClick={event=>{
        if (!workArea.current || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        event.preventDefault();
        workArea.current.focus({preventScroll:true});
        workArea.current.scrollIntoView({block:'start'});
      }}>Skip to the work area</a>
    </header>
    {!canWrite && <p className={styles.readOnly} role="status">You have view-only access to this workspace.</p>}
    <div id="industry-desk" ref={workArea} className={styles.desk} tabIndex={-1}>
      <IndustryDeskBoundary name={name}>
        <Suspense fallback={<p role="status">Loading the {name} work area…</p>}>
          {slug==='hoa-property-management'
      ? <PropertyWorkspaceEntry tenantId={tenantId} canWrite={canWrite} renderLegacy={()=><details className={styles.history}
          onToggle={event=>{if(event.currentTarget.open)setShowEarlierRecords(true);}}>
          <summary>Earlier v2 records</summary>
          <p>Records created in the original board are kept here. They are not automatically moved into the new workspace.</p>
          {showEarlierRecords&&<Legacy baseUrl={baseUrl} routePath={routePath}/>}
        </details>} />
      : <Workspace tenantId={tenantId} canWrite={canWrite}/>}
        </Suspense>
      </IndustryDeskBoundary>
    </div>
    {slug!=='hoa-property-management'&&<details className={styles.history} onToggle={event => { if (event.currentTarget.open) setShowEarlierRecords(true); }}>
      <summary>Earlier v2 records</summary>
      <p>Records created in the original board are kept here. They are not automatically moved into the new workspace.</p>
      {showEarlierRecords && <Legacy baseUrl={baseUrl} routePath={routePath}/>}
    </details>}
  </main>;
}
