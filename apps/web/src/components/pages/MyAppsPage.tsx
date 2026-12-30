'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Image as ImageIcon,
  Ban,
  Building2,
  CheckCircle2,
  Circle,
  Clock,
  ExternalLink,
  Loader2,
  Lock,
  MailCheck,
  Monitor,
  Pin,
  SlidersHorizontal,
  X,
  Rocket,
  Search,
  Settings,
  ShieldCheck,
  Store,
} from 'lucide-react';
import AppLogo from '@/components/AppLogo';
import CatalogAppArtwork from '@/components/CatalogAppArtwork';
import { getAppIdentity, WORKSPACE_START_APPS } from '@/lib/app-logos';
import { useWorkspaceLayout, setWorkspaceLayout } from '@/lib/workspace-layout';
import desktopStyles from './WorkspaceDesktop.module.css';
import {readWorkspaceRecents,saveWorkspaceRecents,recentWorkspaceApps} from '@/lib/workspace-recents';
import { MAX_TASKBAR_PINS, readTaskbarPins, resolveTaskbarApps, saveTaskbarPins } from '@/lib/workspace-taskbar';
import PetHouseholdEntry from '@/components/industry/PetHouseholdEntry';
import {ConsignorPortalEntry} from '@/components/industry/ConsignorPortal';
import { ChurchVolunteerInterestEntry } from '@/components/industry/ChurchVolunteerInterest';
import LunchBreakEntry from '@/components/LunchBreakEntry';
import { lunchBreakGames, LUNCH_BREAK_PATH } from '../../../../../packages/modules/lunch-break.js';
import ModuleLaunchLink from '@/components/ModuleLaunchLink';
import { useAuth } from '@/components/AuthProvider';
import { useTenant } from '@/components/TenantProvider';
import { useToast } from '@/components/Toast';
import {
  badgeStyles,
  buttonStyles,
  cardStyle,
  fontSize,
  radius,
  semantic,
  space,
} from '@/lib/design-tokens';
import { isSuperAdmin, isTenantAdmin as hasTenantAdminRole } from '@/lib/rbac';
import { authApi, modulesApi, tenantApi, trialApi, type CoreSuiteTrialStatus } from '@/lib/auth';
import {
  COMMAND_CENTER_MODULES,
  type OperatorOSModuleRegistryEntry,
} from '@/lib/operatoros-registry';
import { MARKETING_MODULES } from '@/lib/marketing-catalog';

interface MyAppsPageProps {
  onNavigate: (page: string) => void;
}

type AccessSource = 'plan' | 'addon' | 'trial' | 'override' | 'admin_role' | null;
type ModuleCta = 'open' | 'upgrade' | 'buy_addon' | 'coming_soon' | 'disabled';

interface ModuleComponentRef {
  slug: string;
  name: string;
  ord: number;
}

interface ModuleSummary {
  module: {
    id?: string;
    slug: string;
    name: string;
    description: string | null;
    iconUrl?: string | null;
    category?: string | null;
    status: string;
    planMin?: string;
    baseUrl?: string | null;
    ord?: number;
    component?: ModuleComponentRef | null;
  };
  unlocked: boolean;
  access_source: AccessSource;
  cta: ModuleCta;
  upgrade_target_plan?: string | null;
  addon_price_cents?: number | null;
  access_expires_at?: string | null;
  reason?: string;
}

interface ModuleListResponse {
  modules: ModuleSummary[];
  ssoFallback?: boolean;
  warning?: string | null;
}

interface LaunchpadModule {
  registry: OperatorOSModuleRegistryEntry;
  summary: ModuleSummary | null;
  name: string;
  description: string;
  category: string;
  statusLabel: string;
  statusTone: 'success' | 'info' | 'warning' | 'danger' | 'neutral';
  entitlementLabel: string;
  entitlementTone: 'success' | 'info' | 'warning' | 'danger' | 'neutral';
  action: 'launch' | 'stack' | 'planned' | 'disabled' | 'unavailable' | 'tenant_required';
  unlocked: boolean;
  planned: boolean;
  disabled: boolean;
  reason: string | null;
}

const DESKTOP_GROUPS = [
  { title: 'Business operations', slugs: ['tradeflowkit', 'pulsedesk', 'techdeck'] },
  { title: 'Industry apps', slugs: ['church-ops', 'consignment', 'permit-warranty', 'food-truck-ops', 'hoa-property-management', 'pet-service-manager'] },
] as const;

type WorkspaceSearchApp = {
  id: string;
  name: string;
  category: string;
  href?: string;
  logoSlug?: string;
  card?: LaunchpadModule;
};

function WorkspaceStartMenu({ apps, recent, pinned, pinnedIds, onTogglePin, onLaunch,onNativeLaunch,onBrowse }: {
  apps: WorkspaceSearchApp[];
  recent: WorkspaceSearchApp[];
  pinned: WorkspaceSearchApp[];
  pinnedIds: readonly string[];
  onTogglePin?: (id: string) => void;
  onLaunch: (card: LaunchpadModule) => void;
  onNativeLaunch?:(slug:string)=>void;
  onBrowse: () => void;
}) {
  const [open, setOpen] = useState(false);
  const dockRoot = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const startButton = useRef<HTMLButtonElement>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const panelRoot = useRef<HTMLElement>(null);
  const panelId = 'operatoros-workspace-start-panel';
  const needle = query.trim().toLowerCase();
  const matchingApps = apps.filter(app => (app.name + ' ' + app.category).toLowerCase().includes(needle));
  const matchingTools = WORKSPACE_START_APPS.filter(([, label]) => label.toLowerCase().includes(needle));

  useEffect(() => {
    if (open) searchField.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !dockRoot.current?.contains(event.target)) {
        setOpen(false);
        setQuery('');
      }
    }
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  function closeStart() {
    setOpen(false);
    setQuery('');
    startButton.current?.focus();
  }

  const [tool, setTool] = useState<(typeof WORKSPACE_START_APPS)[number][0] | null>(null);
  const [documentText, setDocumentText] = useState('');
  const [note, setNote] = useState('');
  const [table, setTable] = useState<string[][]>(() => Array.from({ length: 8 }, () => ['', '', '', '']));
  const [first, setFirst] = useState('');
  const [second, setSecond] = useState('');
  const [operator, setOperator] = useState('+');
  const x = Number(first), y = Number(second);
  const total = operator === '+' ? x + y : operator === '-' ? x - y : operator === '×' ? x * y : x / y;
  const exportsText = (name: string, body: string, type: string) => {
    const url = URL.createObjectURL(new Blob([body], { type }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const csvCell = (value: string) => {
    const safe = /^[\s\uFEFF]*[=+\-@]/.test(value) && !/^-?\d+(\.\d+)?$/.test(value) ? "'" + value : value;
    return '"' + safe.replaceAll('"', '""') + '"';
  };

  return (
    <div ref={dockRoot} className={desktopStyles.dockWrap} data-testid="workspace-start"
      onKeyDown={event => {
        if (event.key === 'Escape' && open) {
          event.preventDefault();
          event.stopPropagation();
          closeStart();
        }
      }}>
      <nav className={desktopStyles.dock} aria-label="Workspace taskbar">
        <button ref={startButton} type="button" className={desktopStyles.dockAction}
          aria-controls={open ? panelId : undefined} aria-expanded={open} onClick={() => open ? closeStart() : setOpen(true)}>
          <AppLogo slug="operatoros" name="OperatorOS" size={26} /> Start
        </button>
        {pinned.map(app => (
          <ModuleLaunchLink key={app.id} moduleId={app.card?.registry.id} href={app.href} className={desktopStyles.dockAction}
            aria-label={app.name} title={app.name} onLaunch={() => { if (app.card) onLaunch(app.card); else onNativeLaunch?.(app.id); }}>
            <AppLogo slug={app.logoSlug ?? app.id} name={app.name} size={26} />
          </ModuleLaunchLink>
        ))}
        <button type="button" className={desktopStyles.dockAction} onClick={onBrowse}>
          <Store size={16} aria-hidden="true" /> Catalog
        </button>
      </nav>
      {open && <section ref={panelRoot} id={panelId} className={desktopStyles.startPanel} aria-label="Start menu">
      <div className={desktopStyles.sheetCap}><strong>App library</strong>
        <button type="button" aria-label="Close Start menu" onClick={closeStart}><X size={18} /></button>
      </div>
      <label className={desktopStyles.startSearch}>
        <Search size={17} aria-hidden="true" />
        <input ref={searchField} value={query} onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
            if (event.key !== 'ArrowDown' && (event.key !== 'Enter' || !needle)) return;
            const results = Array.from(panelRoot.current?.querySelectorAll<HTMLElement>('[data-workspace-search-result]') ?? []);
            const exact = results.filter(result => result.dataset.workspaceSearchResult?.toLowerCase() === needle);
            const selected = event.key === 'ArrowDown' ? results[0] : exact.length === 1 ? exact[0] : results.length === 1 ? results[0] : undefined;
            if (!selected) return;
            event.preventDefault();
            selected.focus();
            if (event.key === 'Enter') selected.click();
          }}
          type="search" aria-label="Search workspace apps" placeholder="Find an app…" />
      </label>
      {!needle && recent.length > 0 && <>
        <h3>Recently opened</h3>
        <nav className={desktopStyles.startList} aria-label="Recently opened apps">
          {recent.map(app => <ModuleLaunchLink key={app.id} moduleId={app.card?.registry.id} href={app.href}
            style={workspaceTileStyle(app.logoSlug ?? app.id, false)} onLaunch={() => { if (app.card) onLaunch(app.card); else onNativeLaunch?.(app.id); }}>
            <AppLogo slug={app.logoSlug ?? app.id} name={app.name} size={28} /><span>{app.name}</span>
          </ModuleLaunchLink>)}
        </nav>
      </>}
      {matchingTools.length > 0 && <>
      <h3>Quick tools</h3>
      <div className={desktopStyles.startList} aria-label="Start apps">
        {matchingTools.map(([id, label]) => (
          <button key={id} type="button" data-workspace-search-result={label} aria-pressed={tool === id} style={workspaceTileStyle(id, false)} onClick={() => setTool(id)}>
            <AppLogo slug={id} name={label} size={28} /><span>{label}</span>
          </button>
        ))}
      </div>
      </>}
      {needle && matchingApps.length === 0 && matchingTools.length === 0 && <p role="status">No apps match this search.</p>}
      {(tool === 'documents' || tool === 'notes' || tool === 'sheets') &&
        <p style={{ color: semantic.textMuted }}>Drafts stay in this tab. Download a copy before navigating away.</p>}
      {(tool === 'documents' || tool === 'notes') && (
        <>
          <textarea aria-label={tool === 'documents' ? 'Document text' : 'Notes'} rows={6}
            value={tool === 'documents' ? documentText : note}
            onChange={e => tool === 'documents' ? setDocumentText(e.target.value) : setNote(e.target.value)}
            style={{ width: '100%', marginBottom: space.sm }} />
          <button type="button" style={buttonStyles.secondary}
            onClick={() => exportsText(tool === 'documents' ? 'document.txt' : 'notes.txt', tool === 'documents' ? documentText : note, 'text/plain;charset=utf-8')}>
            Download text
          </button>
        </>
      )}
      {tool === 'sheets' && (
        <>
          <div style={{ overflowX: 'auto' }}>
            <table aria-label="Starter spreadsheet">
              <thead><tr>{['A', 'B', 'C', 'D'].map(col => <th key={col} scope="col">{col}</th>)}</tr></thead>
              <tbody>{table.map((row, r) => <tr key={r}>{row.map((value, c) => <td key={c}>
                <input aria-label={String.fromCharCode(65 + c) + (r + 1)} value={value} maxLength={500}
                  onChange={e => { const next = e.target.value; setTable(rows => rows.map((cells, i) => i === r ? cells.map((v, j) => j === c ? next : v) : cells)); }} />
              </td>)}</tr>)}</tbody>
            </table>
          </div>
          <button type="button" style={buttonStyles.secondary}
            onClick={() => exportsText('sheet.csv', table.map(row => row.map(csvCell).join(',')).join('\r\n'), 'text/csv;charset=utf-8')}>Download CSV</button>
        </>
      )}
      {tool === 'calculator' && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: space.sm, alignItems: 'center' }}>
          <input aria-label="First number" type="number" value={first} onChange={e => setFirst(e.target.value)} />
          <select aria-label="Operation" value={operator} onChange={e => setOperator(e.target.value)}>
            {['+', '-', '×', '÷'].map(op => <option key={op}>{op}</option>)}
          </select>
          <input aria-label="Second number" type="number" value={second} onChange={e => setSecond(e.target.value)} />
          <output aria-live="polite">{first === '' || second === '' ? 'Enter two numbers' : Number.isFinite(total) ? String(total) : 'Result unavailable'}</output>
        </div>
      )}
{matchingApps.length > 0 && <>
        <h3>Workspace apps</h3>

        {onTogglePin && <p className={desktopStyles.pinSummary} role="status">{pinnedIds.length} of {MAX_TASKBAR_PINS} taskbar pins used.{pinnedIds.length >= MAX_TASKBAR_PINS ? ' Unpin an app to make room.' : ' Pin an app to keep it one tap away.'}</p>}
        <nav className={desktopStyles.startList} aria-label="Matching workspace apps">
          {matchingApps.map(app => {
            const fixed = pinnedIds.includes(app.id);
            return <div key={app.id} className={desktopStyles.startApp}>
              <ModuleLaunchLink data-workspace-search-result={app.name} moduleId={app.card?.registry.id} href={app.href} style={workspaceTileStyle(app.logoSlug ?? app.id, false)}
                onLaunch={() => { if (app.card) onLaunch(app.card); else onNativeLaunch?.(app.id); }}>
                <AppLogo slug={app.logoSlug ?? app.id} name={app.name} size={30}/><span className={desktopStyles.startAppText}><strong>{app.name}</strong><small aria-hidden="true">{app.category}</small></span>
              </ModuleLaunchLink>
              {onTogglePin && <button type="button" className={desktopStyles.pinButton}
                aria-label={'Pin ' + app.name + ' to taskbar'} aria-pressed={fixed}
                title={fixed ? 'Unpin ' + app.name : 'Pin ' + app.name}
                disabled={!fixed && pinnedIds.length >= MAX_TASKBAR_PINS}
                onClick={() => onTogglePin(app.id)}><Pin size={17} aria-hidden="true" /></button>}
            </div>;
          })}
        </nav>
      </>}
      </section>}
    </div>
  );
}

const NATIVE_APP_LABELS: Readonly<Record<string, string>> = Object.freeze({
  'church-ops': 'Church Ops',
  consignment: 'Consignment',
  'permit-warranty': 'Permit & Warranty',
  'food-truck-ops': 'Food Truck Ops',
  'hoa-property-management': 'HOA & Small Property',
  'pet-service-manager': 'Pet Service Manager',
});

function workspaceTileStyle(slug: string, stacked: boolean): React.CSSProperties {
  const identity = getAppIdentity(slug);
  return {
    ...(stacked ? {} : buttonStyles.secondary),
    color: '#f2f6ff',
    display: 'flex',
    flexDirection: stacked ? 'column' : 'row',
    justifyContent: stacked ? 'center' : 'flex-start',
    alignItems: 'center',
    gap: space.sm,
    minHeight: stacked ? 88 : 46,
    minWidth: 0,
    padding: stacked ? '8px 3px' : '7px 10px',
    textAlign: stacked ? 'center' : 'left',
    textDecoration: 'none',
    overflowWrap: 'normal',
    wordBreak: 'normal',
    lineHeight: 1.22,
    background: !stacked && identity ? 'linear-gradient(145deg, ' + identity.canvas + ', #111927 85%)' : undefined,
    borderColor: !stacked ? identity?.stroke : undefined,
  };
}

const NATIVE_APP_CONTEXT: Readonly<Record<string,string>>=Object.freeze({
  'church-ops':'Congregation and staff operations','consignment':'Intake, sales and consignor records','permit-warranty':'Job, permit and warranty administration',
  'food-truck-ops':'Mobile counter and kitchen workflows','hoa-property-management':'Community and property operations','pet-service-manager':'Pet care scheduling and service records',
});
function GalleryTileBody({slug,name,category,description,status}:{slug:string;name:string;category:string;description?:string;status?:string}){
  const identity=getAppIdentity(slug);
  return <><CatalogAppArtwork slug={slug}/><div className={desktopStyles.galleryCopy}>
    <div className={desktopStyles.galleryTitle}><AppLogo slug={slug} name={name} size={38}/><div><small style={{color:identity?.accent??'#c4d4e3'}}>{category}</small><strong>{name}</strong></div></div>
    {description&&<p>{description}</p>}<span className={desktopStyles.galleryOpen}>{status&&<small className={desktopStyles.galleryStatus}>{status}</small>}<span>Open <ArrowRight size={15} aria-hidden="true"/></span></span>
  </div></>;
}
function NativeLaunchTile({ slug, stacked = false, gallery = false,onNativeLaunch }: { slug: string; stacked?: boolean; gallery?:boolean;onNativeLaunch?:(slug:string)=>void }) {
  const label = NATIVE_APP_LABELS[slug];
  if(gallery)return <a href={`/app/apps/${slug}`} onClick={()=>onNativeLaunch?.(slug)} className={desktopStyles.galleryTile} aria-label={label} data-testid={`workspace-gallery-${slug}`}><GalleryTileBody slug={slug} name={label} category="Industry app" description={NATIVE_APP_CONTEXT[slug]}/></a>;
  return (
    <a href={`/app/apps/${slug}`} onClick={()=>onNativeLaunch?.(slug)} className={stacked ? desktopStyles.appIcon : undefined} style={workspaceTileStyle(slug, stacked)}>
      <AppLogo name={label} slug={slug} size={stacked ? 42 : 32} /><span>{label}</span>
    </a>
  );
}

export function WorkspaceDesktop({ cards, onLaunch, nativeSlugs, recentCards,recentSlugs,onNativeLaunch,onClearRecent,organization, pinScope, onBrowse, onControls, needsSetup, onClassic }: {
  cards: LaunchpadModule[];
  onLaunch: (card: LaunchpadModule) => void;
  nativeSlugs: string[];
  recentCards: LaunchpadModule[];
  recentSlugs?:string[];onNativeLaunch?:(slug:string)=>void;onClearRecent?:()=>void;
  organization?: string;
  pinScope?: string;
  onControls: () => void;
  needsSetup: boolean;
  onClassic: () => void;
  onBrowse: () => void;
}) {
  const primarySlugs = new Set<string>(DESKTOP_GROUPS.flatMap(group => [...group.slugs]));
  const groups = [
    ...DESKTOP_GROUPS.map(group => ({
      title: group.title,
      items: cards.filter(card => (group.slugs as readonly string[]).includes(card.registry.slug)),
    })),
    { title: 'Secondary modules', items: cards.filter(card => !primarySlugs.has(card.registry.slug) && card.registry.slug !== 'ninja-pool-hall') },
  ];
  const [collection, setCollection] = useState('All apps');
  const [deskQuery,setDeskQuery]=useState('');
  const [gallery,setGallery]=useState(false);
  useEffect(()=>{try{setGallery(!!pinScope&&window.localStorage.getItem('operatoros.workspaceGallery.v1:'+pinScope)==='true');}catch{setGallery(false);}},[pinScope]);
  function toggleGallery(){const next=!gallery;setGallery(next);canvas.current?.scrollTo({top:0});if(pinScope)try{window.localStorage.setItem('operatoros.workspaceGallery.v1:'+pinScope,String(next));}catch{/* layout remains session-only */}}

  const games = lunchBreakGames();
  const visibleGroups = groups.filter(g => g.items.length || (nativeSlugs.length && g.title === 'Industry apps'));
  const collections = ['All apps', ...visibleGroups.map(g => g.title), 'Lunch Break'];
  const activeCollection = collections.includes(collection) ? collection : 'All apps';
  const needle=deskQuery.trim().toLocaleLowerCase();
  const matchesDesk=(name:string,category:string,description?:string)=>!needle||`${name} ${category} ${description??''}`.toLocaleLowerCase().includes(needle);
  const shownGroups=visibleGroups.filter(group=>activeCollection==='All apps'||group.title===activeCollection).map(group=>({...group,
    items:group.items.filter(card=>matchesDesk(card.name,group.title+' '+card.category,card.description)),
    native:group.title==='Industry apps'?nativeSlugs.filter(slug=>matchesDesk(NATIVE_APP_LABELS[slug],group.title,NATIVE_APP_CONTEXT[slug])):[],
  })).filter(group=>group.items.length||group.native.length);
  const shownGames=activeCollection==='All apps'||activeCollection==='Lunch Break'?games.filter(game=>matchesDesk(game.name,'Lunch Break')):[];
  const shownCount=shownGroups.reduce((n,group)=>n+group.items.length+group.native.length,0)+shownGames.length;
  const collectionCounts=new Map(visibleGroups.map(group=>[group.title,group.items.length+(group.title==='Industry apps'?nativeSlugs.length:0)]));
  collectionCounts.set('Lunch Break',games.length);
  collectionCounts.set('All apps',Array.from(collectionCounts.values()).reduce((n,count)=>n+count,0));
  const canvas = useRef<HTMLDivElement>(null);
  const changeCollection = (name: string) => { setCollection(name); canvas.current?.scrollTo({ top: 0 }); };
  const changeDeskQuery=(value:string)=>{setDeskQuery(value);canvas.current?.scrollTo({top:0});};
  const [fixedPins, setFixedPins] = useState<string[] | null>(null);
  useEffect(() => { setFixedPins(pinScope ? readTaskbarPins({ getItem: key => window.localStorage.getItem(key) }, pinScope) : null); }, [pinScope]);
  const launchable: WorkspaceSearchApp[] = [
    ...cards.map(card => ({ id: card.registry.slug, name: card.name, category: card.category, card })),
    ...nativeSlugs.map(slug => ({ id: slug, name: NATIVE_APP_LABELS[slug], category: 'Industry apps', href: '/app/apps/' + slug })),
    ...games.map(game => ({ id: 'game-' + game.id, logoSlug: game.id, name: game.name, category: 'Lunch Break games', href: LUNCH_BREAK_PATH + '#' + game.id })),
  ];
  const recent=recentWorkspaceApps(launchable.filter(app=>app.card||nativeSlugs.includes(app.id)),recentSlugs??recentCards.map(card=>card.registry.slug));
  const pinIds = (fixedPins ?? []).filter(id => launchable.some(app => app.id === id));
  const pins = resolveTaskbarApps(launchable, fixedPins === null ? null : pinIds,
    [...recent.map(app=>app.id),...cards.map(card=>card.registry.slug)]);
  const togglePin = pinScope ? (id: string) => {
    if (!launchable.some(app => app.id === id)) return;
    const next = pinIds.includes(id) ? pinIds.filter(value => value !== id) : [...pinIds, id].slice(0, MAX_TASKBAR_PINS);
    setFixedPins(next);
    saveTaskbarPins({ setItem: (key, value) => window.localStorage.setItem(key, value) }, pinScope, next);
  } : undefined;
  return (
    <div data-testid="workspace-desktop" className={desktopStyles.desktop} style={{'--workspace-hero':"url(/app-brand/operatoros-hero.webp)"} as React.CSSProperties}>
      <header className={desktopStyles.headline}>
        <div className={desktopStyles.windowCaption}>
          <span className={desktopStyles.eyebrow}><AppLogo slug="operatoros" name="OperatorOS" size={24}/> OperatorOS / Home</span>
          <h1>Launchpad</h1>
          <span className={desktopStyles.org}>{organization || 'Personal workspace'}</span>
        </div>
        <div className={desktopStyles.systemActions}>
          <button type="button" aria-haspopup="dialog" onClick={onControls}><SlidersHorizontal size={16} /> {needsSetup ? 'Workspace setup' : 'Workspace controls'}</button>
          <button type="button" aria-pressed={gallery} onClick={toggleGallery}><ImageIcon size={16} aria-hidden="true"/> Artwork view</button>
          <button type="button" onClick={onClassic}><Monitor size={15} /> Classic view</button>
        </div>
      </header>
      <div className={desktopStyles.launcherControls}>
        <label className={desktopStyles.launcherSearch}><Search size={18} aria-hidden="true"/><input type="search" value={deskQuery} maxLength={100} onChange={event=>changeDeskQuery(event.target.value)} onKeyDown={event=>{if(event.key==='Escape'&&deskQuery){event.preventDefault();changeDeskQuery('');}}} aria-label="Find apps on this desktop" placeholder="Find an app or service…"/>{deskQuery&&<button type="button" aria-label="Clear desktop app search" onClick={()=>changeDeskQuery('')}><X size={16}/></button>}</label>
        <div role="group" aria-label="App collections" className={desktopStyles.collections}>
          {collections.map(name=><button key={name} aria-pressed={activeCollection===name} type="button" onClick={()=>changeCollection(name)}>{name}<span className={desktopStyles.collectionCount} aria-hidden="true">{collectionCounts.get(name)??0}</span></button>)}
        </div>
      </div>
      <div ref={canvas} className={desktopStyles.groups} role="region" tabIndex={0} aria-label="Desktop applications">
      {gallery&&<aside className={desktopStyles.galleryBanner} style={{backgroundImage:'linear-gradient(90deg,#111b2cf5,#111b2cbf 58%,#111b2c35),url("/app-brand/operatoros-hero.webp")'}} aria-label="Visual application directory"><span>OPERATOROS / APP COLLECTION</span><h2>Your visual app library</h2><p>Choose from the applications available to this organization. Artwork helps identify each app; opening uses its normal authenticated launch.</p></aside>}
      {needle&&<div className={desktopStyles.searchSummary} role="status">{shownCount} {shownCount===1?'entry':'entries'} shown in {activeCollection}. Search changes only the displayed apps.</div>}
      {activeCollection==='All apps'&&!needle&&recent.length>0&&<section aria-label="Reopen recent workspace apps" className={desktopStyles.resumeSection}>
        <div className={desktopStyles.resumeHeader}><div><h3>Pick up where you left off</h3><p>Recently selected apps in this account and organization. Reopens the app home, not a saved record.</p></div>{onClearRecent&&<button type="button" onClick={onClearRecent}>Clear recent apps</button>}</div>
        <div className={desktopStyles.resumeGrid}>{recent.map(app=><ModuleLaunchLink key={app.id} moduleId={app.card?.registry.id} href={app.href} aria-label={'Reopen '+app.name} className={desktopStyles.resumeTile} onLaunch={()=>{if(app.card)onLaunch(app.card);else onNativeLaunch?.(app.id);}}>
          <AppLogo slug={app.logoSlug??app.id} name={app.name} size={34}/><span><strong>{app.name}</strong><small>{app.category}</small></span><ArrowRight size={16} aria-hidden="true"/>
        </ModuleLaunchLink>)}</div></section>}
      {shownGroups.map(group => (
        <section key={group.title} aria-label={group.title} className={desktopStyles.group}>
          <h3>{group.title}<span className={desktopStyles.sectionCount} aria-hidden="true">{group.items.length+group.native.length} apps</span></h3>
          <div className={gallery?desktopStyles.galleryGrid:desktopStyles.iconGrid}>
            {group.native.map(slug => <NativeLaunchTile key={slug} slug={slug} stacked gallery={gallery} onNativeLaunch={onNativeLaunch}/>)}
            {group.items.map(card => (
              <ModuleLaunchLink key={card.registry.slug} moduleId={card.registry.id} onLaunch={event => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) onLaunch(card); }}
                data-testid={'button-launch-' + card.registry.slug}
                aria-label={gallery?card.name:undefined} className={gallery?desktopStyles.galleryTile:desktopStyles.appIcon} style={gallery?undefined:workspaceTileStyle(card.registry.slug, true)}>
                {gallery?<GalleryTileBody slug={card.registry.slug} name={card.name} category={group.title} description={card.description} status={card.statusLabel}/>:<><AppLogo name={card.name} slug={card.registry.slug} iconKey={card.registry.iconName} size={44} /><span>{card.name}</span></>}
              </ModuleLaunchLink>
            ))}
          </div>
        </section>
      ))}
      {cards.length === 0 && nativeSlugs.length === 0 && <p>No apps are available for this organization yet.</p>}
      {needle&&shownCount===0&&<div className={desktopStyles.searchEmpty}><strong>No apps match this search in {activeCollection}.</strong><p>Try a different term or choose All apps. Workspace access is unchanged.</p><button type="button" onClick={()=>{changeDeskQuery('');changeCollection('All apps');}}>Clear search and show all</button></div>}
      {shownGames.length>0&&<section aria-label="Lunch Break" className={desktopStyles.group}>
        <h3><a href={LUNCH_BREAK_PATH} data-testid="lunch-break-entry">Lunch Break</a></h3>
        <div className={gallery?desktopStyles.galleryGrid:desktopStyles.iconGrid}>
          {shownGames.map(({ id, name }) => (
            <a key={id} href={LUNCH_BREAK_PATH + '#' + id} aria-label={gallery?name:undefined} className={gallery?desktopStyles.galleryTile:desktopStyles.appIcon}
              style={gallery?undefined:workspaceTileStyle(id, true)}>
              {gallery?<GalleryTileBody slug={id} name={name} category="Lunch Break" description="Open the existing Lunch Break entry."/>:<><AppLogo name={name} slug={id} size={44} /><span>{name}</span></>}
            </a>
          ))}
        </div>
      </section>}
      </div>
      <WorkspaceStartMenu apps={launchable} recent={recent} pinned={pins} pinnedIds={pinIds} onTogglePin={togglePin} onLaunch={onLaunch} onNativeLaunch={onNativeLaunch} onBrowse={onBrowse} />
    </div>
  );
}

const marketingBySlug = new Map(MARKETING_MODULES.map((m) => [m.slug, m]));

function titleCase(input: string): string {
  return input
    .replace(/[_-]/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function buildLaunchpadModule(
  registry: OperatorOSModuleRegistryEntry,
  summary: ModuleSummary | null,
  hasActiveTenant: boolean,
): LaunchpadModule {
  const dbStatus = summary?.module.status;
  const planned = registry.status === 'planned' || dbStatus === 'coming_soon';
  const disabled = registry.status === 'disabled' || dbStatus === 'disabled';
  const unlocked = summary?.unlocked === true && summary.cta === 'open' && registry.status === 'active';
  const description =
    marketingBySlug.get(registry.slug)?.outcome ||
    summary?.module.description ||
    registry.description;

  if (registry.requiresTenant && !hasActiveTenant) {
    return {
      registry,
      summary,
      name: registry.name,
      description,
      category: registry.category,
      statusLabel: 'Organization needed',
      statusTone: 'warning',
      entitlementLabel: 'Setup incomplete',
      entitlementTone: 'warning',
      action: 'tenant_required',
      unlocked: false,
      planned,
      disabled,
      reason: 'tenant_required',
    };
  }

  if (planned) {
    return {
      registry,
      summary,
      name: registry.name,
      description,
      category: registry.category,
      statusLabel: 'Planned',
      statusTone: 'neutral',
      entitlementLabel: 'Not available yet',
      entitlementTone: 'neutral',
      action: 'planned',
      unlocked: false,
      planned: true,
      disabled,
      reason: summary?.reason ?? 'module_planned',
    };
  }

  if (disabled) {
    return {
      registry,
      summary,
      name: registry.name,
      description,
      category: registry.category,
      statusLabel: 'Unavailable',
      statusTone: 'danger',
      entitlementLabel: 'Unavailable',
      entitlementTone: 'danger',
      action: 'disabled',
      unlocked: false,
      planned,
      disabled: true,
      reason: summary?.reason ?? 'module_disabled',
    };
  }

  if (unlocked) {
    const source = summary?.access_source ?? null;
    const sourceLabel =
      source === 'admin_role' ? 'Administrator access'
      : source === 'addon' ? 'Paid access active'
      : source === 'override' ? 'Access granted'
      : source === 'trial' ? '7-day evaluation access'
      : 'Included in your plan';
    return {
      registry,
      summary,
      name: registry.name,
      description,
      category: summary?.module.category ?? registry.category,
      statusLabel: dbStatus === 'beta' ? 'Beta' : 'Ready to use',
      statusTone: dbStatus === 'beta' ? 'warning' : 'success',
      entitlementLabel: sourceLabel,
      entitlementTone: source === 'admin_role' ? 'info' : 'success',
      action: 'launch',
      unlocked: true,
      planned: false,
      disabled: false,
      reason: null,
    };
  }

  if (!summary) {
    return {
      registry,
      summary,
      name: registry.name,
      description,
      category: registry.category,
      statusLabel: 'Unavailable',
      statusTone: 'danger',
      entitlementLabel: 'Contact support',
      entitlementTone: 'danger',
      action: 'unavailable',
      unlocked: false,
      planned: false,
      disabled: false,
      reason: 'module_not_seeded',
    };
  }

  if (summary.cta === 'buy_addon') {
    return {
      registry,
      summary,
      name: registry.name,
      description,
      category: summary.module.category ?? registry.category,
      statusLabel: 'Application Stack option',
      statusTone: 'info',
      entitlementLabel: 'One included, then $29/month',
      entitlementTone: 'warning',
      action: 'stack',
      unlocked: false,
      planned: false,
      disabled: false,
      reason: summary.reason ?? 'addon_required',
    };
  }

  if (summary.cta === 'upgrade') {
    return {
      registry,
      summary,
      name: registry.name,
      description,
      category: summary.module.category ?? registry.category,
      statusLabel: 'Flagship selection needed',
      statusTone: 'warning',
      entitlementLabel: 'Application Stack',
      entitlementTone: 'warning',
      action: 'stack',
      unlocked: false,
      planned: false,
      disabled: false,
      reason: summary.reason ?? 'upgrade_required',
    };
  }

  return {
    registry,
    summary,
    name: registry.name,
    description,
    category: summary.module.category ?? registry.category,
    statusLabel: 'Access needed',
    statusTone: 'warning',
    entitlementLabel: 'Ask your administrator',
    entitlementTone: 'warning',
    action: 'unavailable',
    unlocked: false,
    planned: false,
    disabled: false,
    reason: summary.reason ?? 'module_access_denied',
  };
}

function toneBadge(tone: LaunchpadModule['statusTone']) {
  if (tone === 'success') return badgeStyles.success;
  if (tone === 'info') return badgeStyles.info;
  if (tone === 'warning') return badgeStyles.warning;
  if (tone === 'danger') return badgeStyles.danger;
  return badgeStyles.neutral;
}

export default function MyAppsPage({ onNavigate }: MyAppsPageProps) {
  const { user, captureIdentity } = useAuth();
  const { activeTenant, activeRole, tenants, allTenants, switchTenant, loading: tenantLoading } = useTenant();
  const { toast } = useToast();
  const tenantId = activeTenant?.id;
  const pinScope = user?.id && tenantId ? JSON.stringify([user.id, tenantId]) : undefined;
  const mounted = useRef(true);
  const accessRead = useRef(0);
  const scope = useRef({ user, tenantId });
  if (scope.current.user !== user || scope.current.tenantId !== tenantId) scope.current = { user, tenantId };
  const [access, setAccess] = useState<{
    owner: () => boolean; summaries: ModuleSummary[]; loading: boolean; error: string | null;
  }>(() => ({ owner: () => false, summaries: [], loading: true, error: null }));
  const accessCurrent = access.owner();
  const summaries = accessCurrent ? access.summaries : [];
  const loading = accessCurrent ? access.loading : Boolean(tenantId);
  const loadError = accessCurrent ? access.error : null;
  const desktopView = useWorkspaceLayout() === 'desktop';
  const toggleDesktopView = () => setWorkspaceLayout(desktopView ? 'standard' : 'desktop');
  const controls = useRef<HTMLDialogElement>(null);
  const openControls = () => controls.current?.showModal();
  const recentWrite=useRef(0);
  const [recentState,setRecentState]=useState<{scope:string|undefined;slugs:string[]}>({scope:undefined,slugs:[]});
  const recentSlugs=pinScope&&recentState.scope===pinScope?recentState.slugs:[];
  const [switchingTenant, setSwitchingTenant] = useState(false);
  const [repairingTenant, setRepairingTenant] = useState(false);
  const trialRead = useRef(0);
  const trialAction = useRef(0);
  const [trialState, setTrialState] = useState<{ owner: () => boolean; value: CoreSuiteTrialStatus | null }>(() => ({ owner: () => false, value: null }));
  const [trialActionState, setTrialActionState] = useState<{ owner: () => boolean; busy: boolean }>(() => ({ owner: () => false, busy: false }));
  const trial = trialState.owner() ? trialState.value : null;
  const trialBusy = trialActionState.owner() && trialActionState.busy;

  const userIsPlatformAdmin = isSuperAdmin((user as any)?.platformRole);
  const userIsTenantAdmin = hasTenantAdminRole(activeRole, (user as any)?.platformRole);
  const userIsTenantOwner = activeRole === 'owner';
  const visibleTenants = userIsPlatformAdmin
    ? mergeTenantListsForSelector(tenants, allTenants)
    : tenants;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; accessRead.current++; trialRead.current++; trialAction.current++; };
  }, []);

  const load = useCallback(async () => {
    const expectedScope = scope.current;
    const identityCurrent = captureIdentity(user);
    if (!mounted.current || !identityCurrent() || expectedScope.user !== user || expectedScope.tenantId !== tenantId) return;
    const read = ++accessRead.current;
    const current = () => mounted.current && accessRead.current === read
      && scope.current === expectedScope && identityCurrent();
    if (!current()) return;
    setAccess({ owner: current, summaries: [], loading: Boolean(tenantId), error: null });
    if (!tenantId) {
      return;
    }
    try {
      const data = (await modulesApi.list()) as ModuleListResponse;
      if (!current()) return;
      setAccess({ owner: current, summaries: data.modules ?? [], loading: false, error: null });
      if (data.ssoFallback && data.warning) toast(data.warning, 'error');
    } catch (err: any) {
      if (!current()) return;
      setAccess({ owner: current, summaries: [], loading: false, error: 'Your tool access could not be loaded. Nothing changed. Check your connection and try again.' });
    }
  }, [tenantId, user, captureIdentity, toast]);

  useEffect(()=>{const refresh=()=>setRecentState({scope:pinScope,slugs:pinScope?readWorkspaceRecents({getItem:key=>window.localStorage.getItem(key)},pinScope):[]});refresh();window.addEventListener('storage',refresh);return()=>window.removeEventListener('storage',refresh);},[pinScope]);

  const loadTrial = useCallback(async () => {
    const identityCurrent = captureIdentity(user);
    if (!mounted.current || !user?.id || !identityCurrent()) return;
    const read = ++trialRead.current;
    const current = () => mounted.current && trialRead.current === read && identityCurrent();
    setTrialState({ owner: current, value: null });
    try {
      const response = await trialApi.status();
      if (current()) setTrialState({ owner: current, value: response.trial });
    } catch {
      if (current()) setTrialState({ owner: current, value: null });
    }
  }, [user, captureIdentity]);

  useEffect(() => {
    void loadTrial();
    return () => { trialRead.current++; };
  }, [loadTrial]);

  useEffect(() => {
    void load();
    return () => { accessRead.current++; };
  }, [load]);

  const cards = useMemo(() => {
    const bySlug = new Map(summaries.map((summary) => [summary.module.slug, summary]));
    return COMMAND_CENTER_MODULES
      .map((entry) => buildLaunchpadModule(entry, bySlug.get(entry.slug) ?? null, !!activeTenant?.id))
      .filter((card) => card.registry.status !== 'hidden');
  }, [summaries, activeTenant?.id]);

  const activeCards = cards.filter((card) => card.action === 'launch');
  const nativeSlugs = activeTenant?.id ? [...new Set(summaries
    .filter(({ module, unlocked, cta }) => Object.prototype.hasOwnProperty.call(NATIVE_APP_LABELS, module.slug) &&
      (module.status === 'live' || module.status === 'beta') && unlocked === true && cta === 'open')
    .map(({ module }) => module.slug))] : [];
  const addableCards = cards.filter((card) =>
    !card.unlocked && !card.planned && card.action !== 'disabled' && card.action !== 'tenant_required'
  );

  const recentCards = useMemo(() => {
    const bySlug = new Map(cards.map((card) => [card.registry.slug, card]));
    return recentSlugs.map((slug) => bySlug.get(slug)).filter((card): card is LaunchpadModule => !!card && card.action === 'launch');
  }, [recentSlugs, cards]);

  const currentRecentSlugs=recentWorkspaceApps([...activeCards.map(card=>({id:card.registry.slug})),...nativeSlugs.map(id=>({id}))],recentSlugs).map(app=>app.id);
  const activationSteps = [
    { label: 'Organization selected', complete: !!activeTenant?.id },
    { label: 'At least one tool is ready', complete: activeCards.length+nativeSlugs.length > 0 },
    { label: 'First tool selected', complete: currentRecentSlugs.length > 0 },
  ];
  const activationComplete = activationSteps.filter((step) => step.complete).length;
  const nextActivationAction = !activeTenant?.id
    ? { label: 'Finish organization setup', setup: true as const }
    : activeCards.length+nativeSlugs.length === 0
      ? { label: 'Review Application Stack', page: 'billing' }
      : currentRecentSlugs.length === 0
        ? { label: 'Choose your first tool', page: 'apps' }
        : { label: 'Browse more tools', page: 'apps' };
  const showSetup = activationComplete < activationSteps.length;

  const repairOrganization = async () => {
    setRepairingTenant(true);
    try {
      const response = await tenantApi.ensurePersonal();
      const tenantId = response?.tenant?.id;
      if (!tenantId) throw new Error('Organization setup did not return an organization.');
      toast(response.created ? 'Your organization is ready.' : 'Your organization access was restored.', 'success');
      await switchTenant(tenantId);
    } catch {
      toast('Organization setup could not be completed. Nothing changed. Retry in a moment or open Help and support.', 'error');
    } finally {
      setRepairingTenant(false);
    }
  };

  function recordRecent(slug:string){
    const currentScope=scope.current,identityCurrent=captureIdentity(user);
    if(!pinScope||!accessCurrent||loading||loadError||!identityCurrent()||currentScope.user!==user||currentScope.tenantId!==tenantId||(!activeCards.some(card=>card.registry.slug===slug)&&!nativeSlugs.includes(slug)))return;
    const write=++recentWrite.current;
    const next=saveWorkspaceRecents({setItem:(key,value)=>window.localStorage.setItem(key,value)},pinScope,[slug,...readWorkspaceRecents({getItem:key=>window.localStorage.getItem(key)},pinScope),...recentSlugs]);
    // Preserve native modifier-click/new-tab semantics; reorder only after dispatch in this exact scope.
    window.setTimeout(()=>{if(mounted.current&&recentWrite.current===write&&scope.current===currentScope&&identityCurrent())setRecentState({scope:pinScope,slugs:next});},0);
  }
  const recordLaunch=(card:LaunchpadModule)=>recordRecent(card.registry.slug);
  function clearRecent(){if(!pinScope||!captureIdentity(user)())return;recentWrite.current++;saveWorkspaceRecents({setItem:(key,value)=>window.localStorage.setItem(key,value)},pinScope,[]);setRecentState({scope:pinScope,slugs:[]});}

  const handleTrialAction = async () => {
    if (!trial || trialBusy) return;
    const identityCurrent = captureIdentity(user);
    if (!mounted.current || !identityCurrent()) return;
    if (trial.state === 'expired' || trial.state === 'revoked' || trial.state === 'already_used') {
      onNavigate('billing');
      return;
    }
    const action = ++trialAction.current;
    const current = () => mounted.current && trialAction.current === action && identityCurrent();
    setTrialActionState({ owner: current, busy: true });
    try {
      if (trial.state === 'verification_required') {
        await authApi.requestEmailVerification(user?.email ?? '');
        if (!current()) return;
        toast('Verification email requested. Open the single-use link in your inbox, then return here.', 'success');
        return;
      }
      if (trial.state === 'eligible') {
        const response = await trialApi.start();
        if (!current()) return;
        const read = ++trialRead.current;
        const trialCurrent = () => mounted.current && trialRead.current === read && identityCurrent();
        setTrialState({ owner: trialCurrent, value: response.trial });
        toast('Your seven-day flagship application trial is active.', 'success');
        if (response.trial.personalTenantId && scope.current.tenantId !== response.trial.personalTenantId) {
          await switchTenant(response.trial.personalTenantId);
        } else {
          await load();
        }
        return;
      }
      if (trial.state === 'active' && trial.personalTenantId && scope.current.tenantId !== trial.personalTenantId) {
        await switchTenant(trial.personalTenantId);
      }
    } catch (error: any) {
      if (!current()) return;
      if (error?.code === 'EMAIL_VERIFICATION_REQUIRED') {
        await loadTrial();
        if (!current()) return;
        toast('Verify your email address before starting the trial.', 'error');
      } else if (error?.code === 'TRIAL_ALREADY_USED') {
        await loadTrial();
        if (!current()) return;
        toast('This verified email has already used the evaluation trial.', 'error');
      } else {
        toast(error?.error || 'The trial action could not be completed. Nothing changed.', 'error');
      }
    } finally {
      if (current()) setTrialActionState({ owner: current, busy: false });
    }
  };

  const handleTenantChange = async (tenantId: string) => {
    if (!tenantId || tenantId === activeTenant?.id) return;
    setSwitchingTenant(true);
    try {
      await switchTenant(tenantId);
    } catch (err: any) {
      setSwitchingTenant(false);
      toast('We could not switch organizations. Your current organization is still active. Try again in a moment.', 'error');
    }
  };

  const panel = (<>
      <header
        style={{
          marginBottom: desktopView ? space.md : space.xl,
          borderRadius: radius.md,
          border: desktopView ? 'none' : `1px solid ${semantic.border}`,
          background: desktopView ? 'transparent' : 'linear-gradient(135deg, rgba(79,140,255,0.11), rgba(75,194,107,0.06)), #121820',
          padding: desktopView ? '4px 0' : '22px',
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 360px), 1fr))',
          gap: space.lg,
          alignItems: 'center',
        }}
      >
        {desktopView ? <h1 style={{ margin: 0, fontSize: 18 }}>Workspace</h1> : <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: fontSize.xs, color: semantic.accent, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 8 }}>
            Workspace home
          </div>
          <h1 style={{ fontSize: 30, lineHeight: 1.1, fontWeight: 800, margin: 0, color: '#fff', letterSpacing: 0 }}>
            Choose what you want to work on
          </h1>
          <p style={{ color: semantic.textMuted, margin: '10px 0 0', fontSize: fontSize.md, lineHeight: 1.55, maxWidth: 680 }}>
            Pick a tool and continue your work. OperatorOS keeps access, team membership, and billing together.
          </p>
        </div>}

        <div style={{ display: 'grid', gap: space.sm }}>
          {!desktopView && <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
              gap: 8,
            }}
          >
            <Metric label="Your tools" value={activeCards.length} tone="success" />
            <Metric label="More tools" value={addableCards.length} tone="info" />
          </div>}
          {visibleTenants.length > 1 && (
            <label
              data-testid="command-center-tenant-selector"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '8px 10px',
                borderRadius: radius.md,
                border: `1px solid ${semantic.border}`,
                background: 'rgba(1,4,9,0.45)',
                color: semantic.textMuted,
                fontSize: fontSize.sm,
              }}
            >
              <Building2 size={14} color={semantic.accent} aria-hidden="true" />
              <span className="ops-visually-hidden">Organization</span>
              <select
                value={activeTenant?.id ?? ''}
                disabled={tenantLoading || switchingTenant}
                onChange={(event) => handleTenantChange(event.target.value)}
                style={{
                  flex: 1,
                  minWidth: 0,
                  border: 'none',
                  outline: 'none',
                  background: 'transparent',
                  color: semantic.text,
                  fontSize: fontSize.body,
                }}
              >
                {visibleTenants.map((tenant) => (
                  <option key={tenant.id} value={tenant.id}>
                    {tenant.name}{tenant.role ? ` (${tenant.role})` : ''}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {userIsTenantAdmin && (
              <button
                data-testid="button-command-center-manage-modules"
                onClick={() => onNavigate('tenant-modules')}
                style={{ ...buttonStyles.secondary, display: 'inline-flex', alignItems: 'center', gap: 6, padding: '7px 11px' }}
              >
                <Settings size={13} aria-hidden="true" /> Manage tool access
              </button>
            )}
            {userIsPlatformAdmin && (
              <button
                data-testid="button-command-center-platform"
                onClick={() => onNavigate('platform')}
                style={{ ...buttonStyles.secondary, display: 'inline-flex', alignItems: 'center', gap: 6, padding: '7px 11px' }}
              >
                <ShieldCheck size={13} aria-hidden="true" /> Platform administration
              </button>
            )}
          </div>
        </div>
      </header>

      {trial && trial.state !== 'unavailable' && (
        <section
          data-testid="core-suite-trial-card"
          aria-label="Flagship application evaluation trial"
          style={{
            marginBottom: space.xl,
            padding: '18px 20px',
            borderRadius: radius.lg,
            border: `1px solid ${trial.state === 'active' ? semantic.accentSuccess + '88' : semantic.accent + '66'}`,
            background: trial.state === 'active'
              ? 'linear-gradient(135deg, rgba(63,185,80,0.13), rgba(79,140,255,0.08)), #121820'
              : 'linear-gradient(135deg, rgba(79,140,255,0.13), rgba(188,140,255,0.08)), #121820',
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))',
            gap: space.lg,
            alignItems: 'center',
          }}
        >
          <div>
            <div style={{ display: 'flex', gap: 9, alignItems: 'center', color: trial.state === 'active' ? semantic.accentSuccess : semantic.accent, fontSize: fontSize.xs, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.08em' }}>
              {trial.state === 'verification_required' ? <MailCheck size={15} /> : <Clock size={15} />}
              No card required
            </div>
            <h2 style={{ color: '#fff', fontSize: 20, margin: '8px 0 5px' }}>
              {trial.state === 'active' ? 'Your flagship application trial is active' : trial.state === 'eligible' ? 'Try the flagship applications for seven days' : trial.state === 'verification_required' ? 'Verify your email to start the trial' : 'Your evaluation period has ended'}
            </h2>
            <p style={{ color: semantic.textMuted, fontSize: fontSize.body, lineHeight: 1.55, margin: 0 }}>
              TradeFlowKit, TechDeck, and PulseDesk {trial.state === 'active'
                ? `are unlocked in your personal workspace${trial.endsAt ? ` until ${new Date(trial.endsAt).toLocaleString()}` : ''}.`
                : trial.state === 'eligible'
                  ? 'will unlock only in your personal workspace. Business add-ons follow their own plan or add-on access.'
                  : trial.state === 'verification_required'
                    ? 'A single-use email link proves the identity eligible for this one-time offer.'
                  : 'Your records are preserved. The organization owner can restore paid access through Application Stack.'}
            </p>
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center' }}>
            {(trial.state !== 'active' || activeTenant?.id !== trial.personalTenantId) && (
              <button
                type="button"
                data-testid="button-core-suite-trial-action"
                disabled={trialBusy}
                onClick={() => void handleTrialAction()}
                style={{ ...buttonStyles.primary, minHeight: 42, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8, background: 'linear-gradient(135deg, #58a6ff, #8b5cf6)' }}
              >
                {trialBusy && <Loader2 size={15} className="spin" />}
                {trial.state === 'verification_required'
                  ? 'Send verification email'
                  : trial.state === 'eligible'
                    ? 'Start my 7-day trial'
                    : trial.state === 'active'
                      ? 'Switch to trial workspace'
                      : 'Review Application Stack'}
              </button>
            )}
          </div>
        </section>
      )}

      {showSetup && <section
        data-testid="ecosystem-activation-path"
        aria-label="Workspace setup progress"
        style={{
          marginBottom: space.xl,
          padding: '16px 18px',
          borderRadius: radius.lg,
          border: `1px solid ${semantic.border}`,
          background: '#121820',
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))',
          gap: space.lg,
          alignItems: 'center',
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 9, flexWrap: 'wrap' }}>
            <h2 style={{ margin: 0, color: '#fff', fontSize: fontSize.lg, fontWeight: 750 }}>
              Workspace setup
            </h2>
            <span style={{ fontSize: fontSize.xs, color: semantic.textMuted }}>
              {activationComplete} of {activationSteps.length} ready
            </span>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 9, marginTop: 12 }}>
            {activationSteps.map((step, index) => (
              <div
                key={step.label}
                data-testid={`activation-step-${index + 1}`}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: 7,
                  minHeight: 34, padding: '6px 10px', borderRadius: radius.pill,
                  color: step.complete ? semantic.text : semantic.textMuted,
                  border: `1px solid ${step.complete ? semantic.accentSuccess + '66' : semantic.border}`,
                  background: step.complete ? 'rgba(63,185,80,0.08)' : 'rgba(1,4,9,0.36)',
                  fontSize: fontSize.sm, fontWeight: 650,
                }}
              >
                {step.complete
                  ? <CheckCircle2 size={14} color={semantic.accentSuccess} />
                  : <Circle size={14} color={semantic.textDim} />}
                <span>{index + 1}. {step.label}</span>
              </div>
            ))}
          </div>
        </div>
        {'setup' in nextActivationAction ? (
          <button
            type="button"
            data-testid="button-finish-organization-setup"
            disabled={repairingTenant}
            onClick={() => void repairOrganization()}
            style={{
              ...buttonStyles.primary,
              minHeight: 40,
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 7,
              background: 'linear-gradient(135deg, #58a6ff, #bc8cff)',
              whiteSpace: 'nowrap',
            }}
          >
            {repairingTenant ? <Loader2 size={14} className="spin" /> : <ArrowRight size={14} />}
            {repairingTenant ? 'Finishing setup…' : nextActivationAction.label}
          </button>
        ) : (
          <button
            data-testid="button-ecosystem-next-action"
            onClick={() => onNavigate(nextActivationAction.page)}
            style={{
              ...buttonStyles.primary,
              minHeight: 40,
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 7,
              background: 'linear-gradient(135deg, #58a6ff, #bc8cff)',
              whiteSpace: 'nowrap',
            }}
          >
            {nextActivationAction.label} <ArrowRight size={14} />
          </button>
        )}
      </section>}

    </>);
  return (
    <div className={desktopView ? desktopStyles.desktopPage : 'ops-page'} data-testid="page-my-apps" data-workspace-surface={desktopView ? 'desktop' : 'classic'}>
      <PetHouseholdEntry />
      <ConsignorPortalEntry />
      <ChurchVolunteerInterestEntry />
      {!desktopView && <LunchBreakEntry />}
      {!desktopView && <button type="button" onClick={toggleDesktopView} style={{ ...buttonStyles.secondary, marginBottom: space.lg }}>
        Workspace desktop view
      </button>}
      {desktopView ? <dialog ref={controls} className={desktopStyles.controlsDialog} aria-label="Workspace controls">
        <div className={desktopStyles.sheetCap}><strong>Control center</strong><button type="button" onClick={() => controls.current?.close()} aria-label="Close workspace controls"><X size={18} /></button></div>
        {panel}
      </dialog> : panel}
      {!desktopView&&currentRecentSlugs.length>0&&<section style={{marginBottom:space.xl}} data-testid="my-apps-recent">
        <SectionTitle icon={<Clock size={13}/>} title="Recently selected"/>
        <button type="button" style={buttonStyles.secondary} onClick={clearRecent}>Clear recent apps</button>
        <div style={{display:'flex',flexWrap:'wrap',gap:space.sm}}>{currentRecentSlugs.map(slug=>{
          const card=recentCards.find(item=>item.registry.slug===slug);
          return card?<ModuleLaunchLink key={slug} moduleId={card.registry.id} data-testid={'recent-app-'+slug} onLaunch={()=>recordLaunch(card)} style={{...buttonStyles.secondary,display:'inline-flex',alignItems:'center',gap:7,padding:'7px 12px',textDecoration:'none'}}>
            <AppLogo name={card.name} slug={slug} iconKey={card.registry.iconName} size={22}/>{card.name}</ModuleLaunchLink>:<NativeLaunchTile key={slug} slug={slug} onNativeLaunch={recordRecent}/>;
        })}</div></section>}

      {loadError && (
        <div
          data-testid="command-center-load-error"
          style={{
            marginBottom: space.lg,
            padding: space.lg,
            borderRadius: radius.md,
            border: `1px solid ${semantic.accentDanger}66`,
            background: 'rgba(248,81,73,0.08)',
            display: 'flex',
            alignItems: 'center',
            gap: space.md,
            color: semantic.text,
          }}
        >
          <AlertTriangle size={18} color={semantic.accentDanger} />
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, color: '#fff' }}>Tool access could not be loaded</div>
            <div style={{ fontSize: fontSize.body, color: semantic.textMuted }}>{loadError}</div>
          </div>
          <button onClick={load} style={buttonStyles.secondary}>Reload tool access</button>
        </div>
      )}

      {loading ? (
        <>{desktopView && <div className={desktopStyles.loadingBar}><span role="status">Loading your applications…</span><button type="button" onClick={openControls}>Workspace controls</button><button type="button" onClick={toggleDesktopView}>Classic view</button></div>}<LoadingGrid /></>
      ) : (
        <>
          {desktopView ? <WorkspaceDesktop key={pinScope ?? 'personal'} pinScope={pinScope} cards={activeCards} onLaunch={recordLaunch} nativeSlugs={nativeSlugs}
            recentCards={recentCards} recentSlugs={currentRecentSlugs} onNativeLaunch={recordRecent} onClearRecent={clearRecent} organization={activeTenant?.name} onBrowse={() => onNavigate('apps')}
            onControls={openControls} onClassic={toggleDesktopView} needsSetup={showSetup} /> : <ModuleSection
            title="Your tools"
            icon={<Rocket size={13} />}
            empty="No tools are ready for this organization yet. An organization administrator can add tool access, or you can review available tools."
            cards={activeCards}
            onLaunch={recordLaunch}
            onNavigate={onNavigate}
            canManage={userIsTenantAdmin}
            canStartCheckout={userIsTenantOwner}
            canViewBilling={userIsTenantAdmin}
          />}

          {!desktopView && nativeSlugs.length > 0 && (
            <section aria-label="Industry apps" style={{ marginBottom: space.lg }}>
              <h2 style={{ fontSize: fontSize.lg }}>Industry apps</h2>
              <div className={desktopStyles.galleryGrid}>
                {nativeSlugs.map(slug => <NativeLaunchTile key={slug} slug={slug} gallery onNativeLaunch={recordRecent}/>)}
              </div>
            </section>
          )}

          {!desktopView && <ModuleSection
            title="More tools you can add"
            icon={<Lock size={13} />}
            empty="Every active tool is already available to this organization."
            cards={addableCards}
            onLaunch={recordLaunch}
            onNavigate={onNavigate}
            canManage={userIsTenantAdmin}
            canStartCheckout={userIsTenantOwner}
            canViewBilling={userIsTenantAdmin}
          />}

        </>
      )}

      {!desktopView && <section
        data-testid="command-center-footer-actions"
        style={{
          marginTop: space.xl,
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 260px), 1fr))',
          gap: space.lg,
        }}
      >
        <button
          onClick={() => onNavigate('apps')}
          style={{
            ...cardStyle,
            borderRadius: radius.md,
            textAlign: 'left',
            cursor: 'pointer',
            color: semantic.text,
            border: `1px dashed ${semantic.accent}`,
            display: 'flex',
            alignItems: 'center',
            gap: space.md,
          }}
        >
          <Store size={20} color={semantic.accent} />
          <span>
            <span style={{ display: 'block', color: '#fff', fontWeight: 700, marginBottom: 3 }}>Browse all tools</span>
            <span style={{ display: 'block', color: semantic.textMuted, fontSize: fontSize.body }}>See what each tool does, what is included, and how to add access.</span>
          </span>
        </button>
      </section>}
    </div>
  );
}

function Metric({ label, value, tone }: { label: string; value: number; tone: LaunchpadModule['statusTone'] }) {
  return (
    <div
      data-testid={`metric-${label.toLowerCase()}`}
      style={{
        border: `1px solid ${semantic.border}`,
        borderRadius: radius.md,
        background: 'rgba(1,4,9,0.42)',
        padding: '9px 10px',
        minWidth: 0,
      }}
    >
      <div style={{ ...toneBadge(tone), display: 'inline-flex', marginBottom: 6 }}>{label}</div>
      <div style={{ color: '#fff', fontSize: 22, fontWeight: 800, lineHeight: 1 }}>{value}</div>
    </div>
  );
}

function SectionTitle({ icon, title }: { icon: React.ReactNode; title: string }) {
  return (
    <h2
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 7,
        fontSize: fontSize.sm,
        color: semantic.textDim,
        textTransform: 'uppercase',
        letterSpacing: '0.06em',
        margin: `0 0 ${space.md}px`,
      }}
    >
      {icon}
      {title}
    </h2>
  );
}

function ModuleSection({
  title,
  icon,
  empty,
  cards,
  onLaunch,
  onNavigate,
  canManage,
  canStartCheckout,
  canViewBilling,
}: {
  title: string;
  icon: React.ReactNode;
  empty: string;
  cards: LaunchpadModule[];
  onLaunch: (card: LaunchpadModule) => void;
  onNavigate: (page: string) => void;
  canManage: boolean;
  canStartCheckout: boolean;
  canViewBilling: boolean;
}) {
  return (
    <section style={{ marginBottom: space.xl }} data-testid={`command-center-section-${title.toLowerCase().replace(/\s+/g, '-')}`}>
      <SectionTitle icon={icon} title={title} />
      {cards.length === 0 ? (
        empty ? (
          <div
            style={{
              padding: space.xl,
              borderRadius: radius.md,
              border: `1px dashed ${semantic.border}`,
              color: semantic.textMuted,
              background: semantic.bgPanel,
            }}
          >
            {empty}
          </div>
        ) : null
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 280px), 1fr))', gap: space.lg }}>
          {cards.map((card) => (
            <ModuleCard
              key={card.registry.slug}
              card={card}
              onLaunch={() => onLaunch(card)}
              onNavigate={onNavigate}
              canManage={canManage}
              canStartCheckout={canStartCheckout}
              canViewBilling={canViewBilling}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function ModuleCard({
  card,
  onLaunch,
  onNavigate,
  canManage,
  canStartCheckout,
  canViewBilling,
}: {
  card: LaunchpadModule;
  onLaunch: () => void;
  onNavigate: (page: string) => void;
  canManage: boolean;
  canStartCheckout: boolean;
  canViewBilling: boolean;
}) {
  const image = getAppIdentity(card.registry.slug)?.thumbnail ?? marketingBySlug.get(card.registry.slug)?.imageSrc;
  const identity = getAppIdentity(card.registry.slug);
  const actionButton = renderActionButton({ card, onLaunch, onNavigate, canStartCheckout, canViewBilling });

  return (
    <article
      data-testid={`command-module-card-${card.registry.slug}`}
      style={{
        ...cardStyle,
        borderRadius: radius.md,
        padding: 0,
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        minHeight: 328,
        borderColor: identity?.stroke,
        opacity: card.action === 'disabled' ? 0.78 : 1,
      }}
    >
      {image && (
        <img
          src={image}
          alt={`${card.name} illustration.`}
          loading="lazy"
          style={{ width: '100%', height: 110, objectFit: 'cover', display: 'block' }}
        />
      )}
      <div style={{ padding: space.lg, display: 'flex', flexDirection: 'column', gap: space.md, flex: 1 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: space.md }}>
          <AppLogo name={card.name} slug={card.registry.slug} iconKey={card.registry.iconName} size={42} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <h3 style={{ margin: 0, color: '#fff', fontSize: fontSize.lg, fontWeight: 750, lineHeight: 1.2 }}>
              {card.name}
            </h3>
            <div style={{ fontSize: fontSize.xs, color: semantic.textDim, textTransform: 'uppercase', letterSpacing: '0.05em', marginTop: 3 }}>
              {titleCase(card.category)}
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          <span data-testid={`module-status-${card.registry.slug}`} style={toneBadge(card.statusTone)}>{card.statusLabel}</span>
          <span data-testid={`module-entitlement-${card.registry.slug}`} style={toneBadge(card.entitlementTone)}>{card.entitlementLabel}</span>
        </div>

        <p style={{ color: semantic.textMuted, fontSize: fontSize.body, lineHeight: 1.45, margin: 0, minHeight: 56 }}>
          {card.description}
        </p>

        <div style={{ marginTop: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {actionButton}
          {canManage && (
            <button
              data-testid={`button-manage-${card.registry.slug}`}
              onClick={() => onNavigate('tenant-modules')}
              style={{ ...buttonStyles.secondary, display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 11px' }}
              title={`Manage ${card.name} access for this organization`}
            >
              <Settings size={13} /> Manage
            </button>
          )}
        </div>
      </div>
    </article>
  );
}

function renderActionButton({
  card,
  onLaunch,
  onNavigate,
  canStartCheckout,
  canViewBilling,
}: {
  card: LaunchpadModule;
  onLaunch: () => void;
  onNavigate: (page: string) => void;
  canStartCheckout: boolean;
  canViewBilling: boolean;
}) {
  if (card.action === 'launch') {
    return (
      <>
        <ModuleLaunchLink
          moduleId={card.registry.id}
          data-testid={`button-launch-${card.registry.slug}`}
          onLaunch={onLaunch}
          style={{ ...buttonStyles.primary, display: 'inline-flex', alignItems: 'center', gap: 7, justifyContent: 'center', flex: 1, textDecoration: 'none' }}
        >
          <Rocket size={14} /> Open {card.name}
        </ModuleLaunchLink>
        <ModuleLaunchLink
          moduleId={card.registry.id}
          openInNewTab
          data-testid={`button-launch-new-tab-${card.registry.slug}`}
          aria-label={`Open ${card.name} in new tab`}
          title={`Open ${card.name} in new tab`}
          onLaunch={onLaunch}
          style={{ ...buttonStyles.secondary, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: '8px 10px', textDecoration: 'none' }}
        >
          <ExternalLink size={14} />
        </ModuleLaunchLink>
      </>
    );
  }

  if (card.action === 'stack') {
    if (canStartCheckout) {
      return (
        <button
          data-testid={`button-stack-${card.registry.slug}`}
          onClick={() => { window.location.href = '/pricing#build-stack'; }}
          style={{ ...buttonStyles.secondary, display: 'inline-flex', alignItems: 'center', gap: 7, justifyContent: 'center', flex: 1 }}
        >
          <Store size={13} /> View pricing options
        </button>
      );
    }
    if (canViewBilling) {
      return (
        <button
          data-testid={`button-view-billing-${card.registry.slug}`}
          onClick={() => onNavigate('tenant-billing')}
          style={{ ...buttonStyles.secondary, display: 'inline-flex', alignItems: 'center', gap: 7, justifyContent: 'center', flex: 1 }}
        >
          <Lock size={13} /> View billing state
        </button>
      );
    }
    return (
      <button
        data-testid={`button-owner-required-${card.registry.slug}`}
        disabled
        title="Ask the organization owner about access to this app"
        style={{ ...buttonStyles.secondary, display: 'inline-flex', alignItems: 'center', gap: 7, justifyContent: 'center', flex: 1, cursor: 'not-allowed' }}
      >
        <Lock size={13} /> Ask owner for access
      </button>
    );
  }

  const disabledLabel =
    card.action === 'planned' ? 'Planned'
    : card.action === 'tenant_required' ? 'Choose an organization'
    : 'Unavailable';
  const Icon =
    card.action === 'planned' ? Clock
    : card.action === 'tenant_required' ? Building2
    : Ban;

  return (
    <button
      data-testid={`button-unavailable-${card.registry.slug}`}
      disabled
      title={card.reason ? titleCase(card.reason) : disabledLabel}
      style={{
        ...buttonStyles.secondary,
        display: 'inline-flex',
        alignItems: 'center',
        gap: 7,
        justifyContent: 'center',
        flex: 1,
        cursor: 'not-allowed',
        color: semantic.textMuted,
      }}
    >
      <Icon size={13} /> {disabledLabel}
    </button>
  );
}

function LoadingGrid() {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 280px), 1fr))', gap: space.lg }} data-testid="my-apps-loading">
      {[0, 1, 2].map((i) => (
        <div
          key={i}
          style={{
            ...cardStyle,
            borderRadius: radius.md,
            minHeight: 240,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: semantic.textMuted,
            gap: 8,
          }}
        >
          <Loader2 size={16} />
          Loading tool access
        </div>
      ))}
    </div>
  );
}

function mergeTenantListsForSelector<T extends { id: string }>(member: T[], all: T[]): T[] {
  const byId = new Map<string, T>();
  for (const t of all) byId.set(t.id, t);
  for (const t of member) byId.set(t.id, { ...byId.get(t.id), ...t });
  return Array.from(byId.values());
}
