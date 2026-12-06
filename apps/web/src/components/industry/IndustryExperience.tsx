'use client';

import { useState, type ComponentType, type CSSProperties } from 'react';
import { useTenant } from '@/components/TenantProvider';
import { useModuleAccessLevel } from '@/components/ModuleAccessContext';
import AppLogo from '@/components/AppLogo';
import type { IndustrySlug } from '@/lib/auth';
import { getAppIdentity } from '@/lib/app-logos';
import ChurchOperations from './ChurchOperations';
import ConstructionOperations from './ConstructionOperations';
import ConsignmentOperations from './ConsignmentOperations';
import FoodTruckOperations from './FoodTruckOperations';
import PropertyOperations from './PropertyOperations';
import PetServiceOperations from './PetServiceOperations';
import styles from './industry-experience.module.css';

const identities = {
  'church-ops': { name: 'Church Ops', cue: 'People • services • readiness', title: 'Ready for the next service',
    copy: 'Build the team, cover every role, and see what still needs attention before doors open.',
    accent: '#ffd288', canvas: '#302136', light: '#8a4b55', panels: ['Service plan', 'Coverage', 'Handoffs'] },
  consignment: { name: 'Consignment', cue: 'Inventory • sales • settlement', title: 'From rack to settlement',
    copy: 'Track what is in the shop, who owns it, and what each recorded sale owes.',
    accent: '#fcb5e9', canvas: '#291630', light: '#733d75', panels: ['Consignors', 'Inventory', 'Settlement'] },
  'permit-warranty': { name: 'Permit & Warranty', cue: 'Projects • inspections • turnover', title: 'Get the job to sign-off',
    copy: 'See which permits, inspections, or closeout requirements are holding up the next milestone.',
    accent: '#83e2ff', canvas: '#102a3e', light: '#1f566b', panels: ['Permits', 'Inspections', 'Closeout'] },
  'food-truck-ops': { name: 'Food Truck Ops', cue: 'Stops • prep • service', title: 'Make the next stop run smoothly',
    copy: 'Turn an upcoming stop into a working crew brief, prep list, and end-of-service record.',
    accent: '#ffcb6d', canvas: '#381c22', light: '#a64b32', panels: ['Run sheet', 'Prep list', 'Closeout'] },
  'hoa-property-management': { name: 'HOA & Small Property', cue: 'Units • maintenance • follow-through',
    title: 'Keep each property moving', copy: 'Find the unit, route the repair, and keep it visible until the work is accepted.',
    accent: '#b9edab', canvas: '#142d2b', light: '#446950', panels: ['Units', 'Work orders', 'Due queue'] },
  'pet-service-manager': { name: 'Pet Service Manager', cue: 'Households • visits • care', title: 'Know who’s coming next',
    copy: 'Keep pet profiles and daily visits together, from booking and arrival to the follow-up note.',
    accent: '#d7c2ff', canvas: '#241d42', light: '#5d4e8b', panels: ['Pet records', 'Agenda', 'Follow-up'] },
} satisfies Record<IndustrySlug, { name: string; cue: string; title: string; copy: string; accent: string; canvas: string; light: string; panels: string[] }>;

const workspaces = {
  'church-ops': ChurchOperations, consignment: ConsignmentOperations, 'permit-warranty': ConstructionOperations,
  'food-truck-ops': FoodTruckOperations, 'hoa-property-management': PropertyOperations, 'pet-service-manager': PetServiceOperations,
};

export function isIndustryOperationsSlug(slug: string): slug is IndustrySlug {
  return Object.hasOwn(identities, slug);
}

// Original SVG artwork, tailored to each brand instead of a recolored stock graphic.
function Illustration({ slug }: { slug: IndustrySlug }) {
  const art = {
    'church-ops': <g>
      <path d="M100 206v-68c0-48 32-81 72-110 41 29 72 62 72 110v68z" fill="currentColor" opacity=".12"/>
      <path d="M100 206v-68c0-48 32-81 72-110 41 29 72 62 72 110v68M119 206v-66c0-36 23-64 53-88 30 24 53 52 53 88v66M172 81v107m-39-61h78M82 206h180"/>
      <path d="m141 171 31-27 31 27-31 17zM65 99l10-14m189 13 12-15m-19-34 8-12m-180 18-8-12" opacity=".65"/>
      <circle cx="172" cy="125" r="20" opacity=".78"/>
    </g>,
    consignment: <g>
      <path d="M58 69h234M74 69v137m202-137v137M61 206h226"/>
      <path d="M124 113v-9c0-12 19-12 19-1 0 8-10 10-10 17l-41 26c-6 4-3 10 3 10h76c6 0 8-6 2-10l-40-26" opacity=".75"/>
      <path d="m185 119 22-19h57v58l-22 22-57-57z" fill="currentColor" fillOpacity=".12"/>
      <circle cx="243" cy="121" r="6"/><path d="m205 135 25 25m-16-34 26 25" opacity=".75"/>
      <path d="M84 185h90m-90 8h47m121-16 16-16" opacity=".5"/>
    </g>,
    'permit-warranty': <g>
      <path d="M57 34h234v178H57zM78 54h192v138H78zm0 49h68v-49m0 49v89m0-45h124m-55 0v45m-27-138v57h82" fill="currentColor" fillOpacity=".04"/>
      <path d="M67 24h214m20 21v153M105 113v45m-13-22h26m108-40 11 11 21-23"/>
      <path d="M162 163h27m-27 8h20m49 4h21M91 69h28m-28 9h17" opacity=".6"/>
      <circle cx="237" cy="96" r="25" opacity=".62"/>
    </g>,
    'food-truck-ops': <g>
      <path d="M45 181h265M68 148V82a10 10 0 0 1 10-10h137l46 36h24l10 14v26z" fill="currentColor" fillOpacity=".12"/>
      <path d="M88 91h93v39H88zM92 93l10-14h68l11 14M88 114h93m34-22 26 27h-26zM214 132h11m35 4h33"/>
      <circle cx="114" cy="152" r="21" fill="var(--industry-canvas)"/><circle cx="248" cy="152" r="21" fill="var(--industry-canvas)"/>
      <circle cx="114" cy="152" r="8"/><circle cx="248" cy="152" r="8"/>
      <path d="M119 57c-17-9 9-18-6-28m25 28c-17-9 9-18-6-28m25 28c-17-9 9-18-6-28" opacity=".62"/>
    </g>,
    'hoa-property-management': <g>
      <path d="m56 109 51-46 51 46m-88-11v84h74V98m14 6 46-46 53 46m-86-11v89h73V93m-1 13 37-28 41 35m-64-16v85h50v-81" fill="currentColor" fillOpacity=".08"/>
      <path d="M91 182v-46h31v46m71 0v-46h29v46m54 0v-38h20v38m-184-75h-14m111-3h-14M50 192h266"/>
      <path d="M68 203h230m-141-7v16m99-16v16" opacity=".45"/>
      <circle cx="268" cy="54" r="17" opacity=".62"/>
    </g>,
    'pet-service-manager': <g>
      <path d="M71 131c21-53 61-42 77-17 16 26-20 54-45 36-26-18 17-58 57-50" strokeDasharray="4 8" opacity=".55"/>
      <path d="M191 164c-16 1-27-7-27-18 0-9 9-15 17-24 10-12 17-30 34-30 17 0 24 18 34 30 8 9 17 15 17 24 0 11-11 19-27 18-11 0-15-5-24-5s-13 5-24 5z" fill="currentColor" fillOpacity=".18"/>
      <ellipse cx="167" cy="97" rx="12" ry="17" transform="rotate(-27 167 97)"/><ellipse cx="196" cy="75" rx="12" ry="17" transform="rotate(-11 196 75)"/>
      <ellipse cx="233" cy="75" rx="12" ry="17" transform="rotate(11 233 75)"/><ellipse cx="263" cy="97" rx="12" ry="17" transform="rotate(27 263 97)"/>
      <path d="m286 54 5 10 11 2-9 7 2 11-9-6-10 6 3-11-9-7 11-2z" opacity=".7"/>
    </g>,
  }[slug];
  return <svg className={styles.art} viewBox="0 0 350 230" aria-hidden="true" focusable="false" fill="none"
    stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
    <circle cx="173" cy="117" r="101" opacity=".15"/><circle cx="173" cy="117" r="109" opacity=".08"/>
    {art}
  </svg>;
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
  const [showEarlierRecords, setShowEarlierRecords] = useState(false);
  const identity = identities[slug];
  const Workspace = workspaces[slug];
  const appBrand = getAppIdentity(slug);
  const palette = { '--industry-accent': appBrand?.accent ?? identity.accent, '--industry-canvas': appBrand?.canvas ?? identity.canvas, '--industry-glow': identity.light } as CSSProperties;
  return <main className={styles.workspace} style={palette} data-industry={slug}>
    <header className={styles.hero}>
      <div className={styles.copy}>
        <div className={styles.identity}><AppLogo name={identity.name} slug={slug} size={44}/><span>{identity.name}</span></div>
        <p className={styles.kicker}>{identity.cue}</p>
        <h1>{identity.title}</h1>
        <p className={styles.deck}>{identity.copy}</p>
        <ul className={styles.labels} aria-label="Workspace areas">{identity.panels.map(n => <li key={n}>{n}</li>)}</ul>
      </div>
      <Illustration slug={slug}/>
    </header>
    {!canWrite && <p className={styles.readOnly} role="status">You have view-only access to this workspace.</p>}
    <Workspace tenantId={tenantId} canWrite={canWrite}/>
    <details className={styles.history} onToggle={event => { if (event.currentTarget.open) setShowEarlierRecords(true); }}>
      <summary>Earlier v2 records</summary>
      <p>Records created in the original board are kept here. They are not automatically moved into the new workspace.</p>
      {showEarlierRecords && <Legacy baseUrl={baseUrl} routePath={routePath}/>}
    </details>
  </main>;
}
