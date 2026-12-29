'use client';

import { useEffect, useMemo, useState } from 'react';
import { Search, Filter, Settings as SettingsIcon, Lock, ExternalLink } from 'lucide-react';
import { modulesApi, meApi } from '@/lib/auth';
import { useToast } from '@/components/Toast';
import { useAuth } from '@/components/AuthProvider';
import { colors } from '@/lib/design-tokens';
import { MARKETING_MODULES } from '@/lib/marketing-catalog';
import { EmptyState, ErrorState, PageHeader } from '@/components/ExperiencePrimitives';
import ModuleLaunchLink from '@/components/ModuleLaunchLink';
import { getModuleById } from '../../../../../packages/modules/registry.js';
import LunchBreakEntry from '@/components/LunchBreakEntry';
import IndependentToolsCatalog from '@/components/IndependentToolsCatalog';
import AppLogo from '@/components/AppLogo';
import CatalogAppArtwork from '@/components/CatalogAppArtwork';
import {getAppIdentity} from '@/lib/app-logos';

type AccessSource = 'plan' | 'addon' | 'trial' | 'override' | 'admin_role' | null;
type ModuleCta = 'open' | 'upgrade' | 'buy_addon' | 'coming_soon' | 'disabled';

interface ModuleComponentRef {
  slug: string;
  name: string;
  ord: number;
}

interface ModuleSummary {
  module: {
    id: string;
    slug: string;
    name: string;
    description: string | null;
    iconUrl: string | null;
    category: string | null;
    status: string;
    planMin: string;
    baseUrl: string;
    ord: number;
    component?: ModuleComponentRef | null;
  };
  unlocked: boolean;
  access_source: AccessSource;
  cta: ModuleCta;
  upgrade_target_plan: string | null;
  addon_price_cents: number | null;
  reason?: string;
}

interface ModuleListResponse {
  modules: ModuleSummary[];
  ssoFallback: boolean;
  warning: string | null;
}

const sourceLabel: Record<string, { label: string; color: string; bg: string }> = {
  plan:       { label: 'Included',  color: '#3fb950', bg: 'rgba(63,185,80,0.15)' },
  addon:      { label: 'Paid access', color: '#bc8cff', bg: 'rgba(188,140,255,0.15)' },
  trial:      { label: 'Trial access', color: '#58a6ff', bg: 'rgba(88,166,255,0.15)' },
  active:     { label: 'Access active', color: '#3fb950', bg: 'rgba(63,185,80,0.15)' },
  override:   { label: 'Access granted', color: '#58a6ff', bg: 'rgba(88,166,255,0.15)' },
  admin_role: { label: 'Administrator', color: '#f0b400', bg: 'rgba(240,180,0,0.15)' },
  locked:     { label: 'Not included', color: '#8b949e', bg: 'rgba(139,148,158,0.15)' },
};

const statusLabel: Record<string, { label: string; color: string }> = {
  live:        { label: 'Ready',       color: '#3fb950' },
  beta:        { label: 'Beta',        color: '#d29922' },
  coming_soon: { label: 'Coming soon', color: '#8b949e' },
  disabled:    { label: 'Unavailable', color: '#f85149' },
};

const nativeIndustrySlugs = new Set([
  'church-ops', 'consignment', 'permit-warranty', 'food-truck-ops',
  'hoa-property-management', 'pet-service-manager',
]);

function catalogLaunchTarget(module: ModuleSummary['module'], unlocked: boolean, cta: ModuleCta): 'native' | 'hosted' | undefined {
  if (!unlocked || cta !== 'open' || !['live', 'beta'].includes(module.status)) return;
  if (nativeIndustrySlugs.has(module.slug)) return 'native';
  const canonical = getModuleById(module.slug);
  return canonical?.status === 'active' ? 'hosted' : undefined;
}

const marketingBySlug = new Map(MARKETING_MODULES.map((m) => [m.slug, m]));

function accessReason(reason?: string): string {
  const messages: Record<string, string> = {
    addon_required: 'Available through Application Stack',
    module_access_denied: 'Ask an organization admin for access',
    module_disabled: 'Temporarily unavailable',
    module_not_seeded: 'Not available in this workspace',
    module_planned: 'Planned for a future release',
    tenant_required: 'Choose an organization first',
    upgrade_required: 'Choose a flagship through Application Stack',
  };
  return reason ? (messages[reason] ?? 'Access is not available for this organization') : '';
}

function humanize(value: string): string {
  return value
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, letter => letter.toUpperCase());
}

export default function AppsPage({ onNavigate }: { onNavigate?: (page: string) => void } = {}) {
  const [modules, setModules] = useState<ModuleSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [warningShown, setWarningShown] = useState(false);
  const [search, setSearch] = useState('');
  const [activeCategory, setActiveCategory] = useState<string>('all');
  // Access administration and billing authority are deliberately separate.
  // Owners may start Application Stack checkout, tenant/platform admins can
  // inspect billing and manage access, and other members receive instructions.
  const [isTenantAdmin, setIsTenantAdmin] = useState(false);
  const [isTenantOwner, setIsTenantOwner] = useState(false);
  const [requested, setRequested] = useState<Record<string, boolean>>({});
  const { toast } = useToast();
  const { user } = useAuth();
  // Platform super_admins always see Manage parity, even if their active
  // tenant role isn't owner/admin — matches the role contract documented
  // for the Manage CTA on App Marketplace cards.
  const isPlatformSuperAdmin = (user as any)?.platformRole === 'super_admin';

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const t = await meApi.tenants();
        const current = t.current ?? t.tenants?.[0]?.id;
        const row = current ? t.tenants.find((x: any) => x.id === current) : null;
        if (alive) {
          setIsTenantOwner(row?.role === 'owner');
          setIsTenantAdmin(
            isPlatformSuperAdmin || row?.role === 'owner' || row?.role === 'admin',
          );
        }
      } catch {
        // tenants() failed — still grant Manage parity to platform super_admins.
        if (alive && isPlatformSuperAdmin) setIsTenantAdmin(true);
      }
    })();
    return () => { alive = false; };
  }, [isPlatformSuperAdmin]);

  const load = async () => {
    try {
      setLoading(true);
      setLoadError(false);
      const data = (await modulesApi.list()) as ModuleListResponse;
      setModules(data.modules);
      if (data.ssoFallback && data.warning && !warningShown) {
        toast(data.warning, 'error');
        setWarningShown(true);
      }
    } catch (err: any) {
      setModules([]);
      setLoadError(true);
      toast('We could not load the tool catalog. Your access has not changed. Try again in a moment.', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Hooks must be called unconditionally — keep useMemo above the early
  // return so React's hook order is stable across renders.
  const categories = useMemo(
    () => ['all', ...Array.from(new Set(modules.map(m => m.module.category).filter(Boolean) as string[]))],
    [modules],
  );

  // Status / availability filter chips. Required by Gate 3 IA contract.
  const statusFilters = ['all', 'installed', 'available', 'addons', 'beta', 'coming_soon'] as const;
  type StatusFilter = typeof statusFilters[number];
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  const matchesStatus = (s: ModuleSummary, f: StatusFilter): boolean => {
    switch (f) {
      case 'all': return true;
      case 'installed': return s.unlocked === true;
      case 'available': return s.unlocked !== true && s.cta !== 'coming_soon' && s.cta !== 'disabled';
      case 'addons': return s.cta === 'buy_addon' || s.access_source === 'addon';
      case 'beta': return s.module.status === 'beta';
      case 'coming_soon': return s.module.status === 'coming_soon' || s.cta === 'coming_soon';
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return modules.filter(s => {
      const m = s.module;
      if (activeCategory !== 'all' && m.category !== activeCategory) return false;
      if (!matchesStatus(s, statusFilter)) return false;
      if (!q) return true;
      return (m.name+' '+(m.description??'')+' '+(marketingBySlug.get(m.slug)?.outcome??'')).toLowerCase().includes(q);
    });
  }, [modules, search, activeCategory, statusFilter]);

  // Task #115: group the (already filtered) cards under their platform
  // component heading, ordered by component `ord`. The component metadata
  // is server-provided (no hardcoded slug→component map here). Sections
  // with no matching modules are dropped, so empty components (e.g. Command
  // Center, which has no live modules) never render a header. Modules with
  // no component fall into a trailing "Other" bucket.
  const groupedSections = useMemo(() => {
    const bySlug = new Map<string, { component: ModuleComponentRef; modules: ModuleSummary[] }>();
    const ungrouped: ModuleSummary[] = [];
    for (const s of filtered) {
      const c = s.module.component;
      if (!c) { ungrouped.push(s); continue; }
      let bucket = bySlug.get(c.slug);
      if (!bucket) { bucket = { component: c, modules: [] }; bySlug.set(c.slug, bucket); }
      bucket.modules.push(s);
    }
    const sections = Array.from(bySlug.values())
      .sort((a, b) => a.component.ord - b.component.ord)
      .map(b => ({ slug: b.component.slug, name: b.component.name, modules: b.modules }));
    if (ungrouped.length > 0) {
      sections.push({ slug: 'other', name: 'Other', modules: ungrouped });
    }
    return sections;
  }, [filtered]);

  const renderCard = ({ module: m, unlocked, access_source, cta, reason }: ModuleSummary) => {
    const srcKey=unlocked?(access_source??'active'):'locked';
    const src=sourceLabel[srcKey]??(unlocked?sourceLabel.active:sourceLabel.locked);
    const status=statusLabel[m.status]??{label:'Status not confirmed',color:colors.textMuted};
    const marketing = marketingBySlug.get(m.slug);
    const identity=getAppIdentity(m.slug);
    const launchTarget = catalogLaunchTarget(m, unlocked, cta);
    const nativeHref = launchTarget === 'native' ? '/app/apps/' + m.slug : undefined;

    return (
      <div
        key={m.slug}
        data-testid={`module-card-${m.slug}`}
        style={{
          background: colors.bgSecondary,
          border: `1px solid ${identity?.stroke??colors.border}`,
          borderRadius: 12,
          minWidth:0,
          padding: 0,
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          overflow: 'hidden',
          opacity: unlocked ? 1 : 0.85,
          transition: 'transform 0.15s, border-color 0.15s, box-shadow 0.15s',
        }}
        onMouseEnter={e => {
          e.currentTarget.style.transform = 'translateY(-2px)';
          e.currentTarget.style.borderColor = colors.accent;
          e.currentTarget.style.boxShadow = '0 4px 16px rgba(88,166,255,0.12)';
        }}
        onMouseLeave={e => {
          e.currentTarget.style.transform = 'none';
          e.currentTarget.style.borderColor = identity?.stroke??colors.border;
          e.currentTarget.style.boxShadow = 'none';
        }}
      >
        {identity?<div style={{padding:'8px 8px 0'}}><CatalogAppArtwork slug={m.slug}/></div>:marketing?.imageSrc?<img src={marketing.imageSrc} alt="" loading="lazy" decoding="async" style={{width:'100%',height:128,objectFit:'cover',display:'block'}}/>:null}
        <div style={{ display: 'flex', flexWrap:'wrap',alignItems: 'center', gap: 12, padding: identity||marketing?.imageSrc ? '0 16px' : '16px 16px 0' }}>
          <AppLogo name={m.name} slug={m.slug} size={44}/>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 700, fontSize: 16, color: '#fff',overflowWrap:'anywhere' }} data-testid={`module-name-${m.slug}`}>{m.name}</div>
            <div style={{ fontSize: 11,color:identity?.accent??colors.textMuted,fontWeight:650 }}>{m.category?humanize(m.category):'Tool'}</div><div style={{ fontSize: 11, color: status.color, fontWeight: 650,display:'inline-flex',gap:5,alignItems:'center' }}><span aria-hidden="true" style={{width:6,height:6,borderRadius:'50%',background:'currentColor'}}/>{status.label}</div>
          </div>
          <span data-testid={`module-source-${m.slug}`} style={{
            fontSize: 11, padding: '4px 8px', borderRadius: 6,overflowWrap:'anywhere',maxWidth:'100%',
            background: src.bg, color: src.color, fontWeight: 600,
          }}>{src.label}</span>
        </div>

        <div style={{ fontSize: 13, color: colors.textMuted, minHeight: 36, padding: '0 16px',lineHeight:1.45,overflowWrap:'anywhere' }}>
          {marketing?.outcome || m.description || 'A business tool available through OperatorOS.'}
        </div>

        <div style={{ display: 'flex', flexWrap:'wrap',gap:6,alignItems: 'center', justifyContent: 'space-between', fontSize: 11, color: colors.textDim, padding: '0 16px',overflowWrap:'anywhere' }}>
          <span>
            <strong style={{ color: colors.text }}>{marketing?.packageLabel ?? 'OperatorOS tool'}</strong>
          </span>
          {!unlocked && reason && (
            <span data-testid={`module-reason-${m.slug}`} style={{ fontStyle: 'italic' }}>
              {accessReason(reason)}
            </span>
          )}
        </div>

        {requested[m.slug] && (
          <div role="status" style={{ margin: '0 20px', padding: '9px 10px', borderRadius: 8, border: `1px solid ${colors.accentPurple}55`, background: `${colors.accentPurple}12`, color: colors.text, fontSize: 12, lineHeight: 1.45 }}>
            Ask your organization owner or administrator to open Tool access and add {m.name} for you.
          </div>
        )}

        <div style={{ display: 'flex', flexWrap:'wrap',gap: 8, marginTop: 'auto', padding: '0 16px 16px' }}>
          {launchTarget && (
            <ModuleLaunchLink
              moduleId={m.slug}
              href={nativeHref}
              data-testid={`button-launch-${m.slug}`}
              style={{
                flex: 1, minHeight: 44, padding: '8px 14px', borderRadius: 8, border: 'none',
                background: colors.accent, color: '#fff', fontWeight: 600,
                fontSize: 13, cursor: 'pointer', textDecoration: 'none',
                display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              }}
            >
              Open {m.name}
            </ModuleLaunchLink>
          )}
          {launchTarget && (
            <ModuleLaunchLink
              moduleId={m.slug}
              href={nativeHref}
              openInNewTab
              data-testid={`button-launch-new-tab-${m.slug}`}
              aria-label={`Open ${m.name} in new tab`}
              title={`Open ${m.name} in new tab`}
              style={{
                minHeight: 44, padding: '8px 12px', borderRadius: 8,
                border: `1px solid ${colors.border}`, background: 'transparent',
                color: colors.textMuted, textDecoration: 'none',
                display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              }}
            >
              <ExternalLink size={14} aria-hidden="true" />
            </ModuleLaunchLink>
          )}
          {cta === 'open' && !launchTarget && <span>Launch unavailable</span>}
          {isTenantAdmin && (
            <button
              data-testid={`button-manage-${m.slug}`}
              onClick={() => onNavigate ? onNavigate('tenant-modules') : null}
              title={`Manage ${m.name} access for this organization`}
              style={{
                minHeight: 44, padding: '8px 12px', borderRadius: 8,
                border: `1px solid ${colors.border}`, background: 'transparent',
                color: colors.textMuted, fontSize: 12, cursor: 'pointer',
                display: 'inline-flex', alignItems: 'center', gap: 4,
              }}
            >
              <SettingsIcon size={12} aria-hidden="true" /> Manage access
            </button>
          )}
          {cta === 'coming_soon' && (
            <button
              data-testid={`button-comingsoon-${m.slug}`}
              disabled
              title={reason ? reason.replace(/_/g, ' ') : 'This module is not available yet'}
              style={{
                flex: 1, minHeight: 44, padding: '8px 14px', borderRadius: 8, border: `1px solid ${colors.border}`,
                background: 'transparent', color: colors.textMuted, fontSize: 13, cursor: 'not-allowed',
              }}
            >Coming soon</button>
          )}
          {(cta === 'buy_addon' || cta === 'upgrade') && isTenantOwner && (
            <button
              data-testid={`button-stack-${m.slug}`}
              onClick={() => { window.location.href = '/pricing#build-stack'; }}
              style={{
                flex: 1, minHeight: 44, padding: '8px 14px', borderRadius: 8,
                border: `1px solid ${colors.accent}`, background: 'transparent',
                color: colors.accent, fontSize: 13, fontWeight: 600, cursor: 'pointer',
              }}
            >
              Configure Application Stack
            </button>
          )}
          {(cta === 'buy_addon' || cta === 'upgrade') && !isTenantOwner && isTenantAdmin && (
            <button
              data-testid={`button-view-billing-${m.slug}`}
              onClick={() => onNavigate ? onNavigate('tenant-billing') : null}
              style={{
                flex: 1, minHeight: 44, padding: '8px 14px', borderRadius: 8,
                border: `1px solid ${colors.border}`, background: 'transparent',
                color: colors.textMuted, fontSize: 13, fontWeight: 600, cursor: 'pointer',
              }}
            >
              View billing state
            </button>
          )}
          {(cta === 'buy_addon' || cta === 'upgrade') && !isTenantOwner && !isTenantAdmin && (
            <button
              data-testid={`button-request-${m.slug}`}
              onClick={() => {
                setRequested(r => ({ ...r, [m.slug]: true }));
                toast('Ask your organization owner to add this tool through Application Stack.', 'success');
              }}
              style={{
                flex: 1, minHeight: 44, padding: '8px 14px', borderRadius: 8,
                border: `1px solid ${colors.accentPurple}`, background: 'transparent',
                color: colors.accentPurple, fontSize: 13, fontWeight: 600, cursor: 'pointer',
              }}
            >
              <Lock size={12} aria-hidden="true" /> Ask owner for access
            </button>
          )}
          {cta === 'disabled' && (() => {
            // Disambiguate the disabled state:
            //   - module is live & not assigned to caller -> Request access
            //     (regular members) or Manage (tenant admins, already
            //     rendered above).
            //   - module is offline or hard-disabled -> Unavailable.
            const isLockedLive = m.status === 'live' && !unlocked;
            if (isLockedLive && !isTenantAdmin) {
              const sent = !!requested[m.slug];
              return (
                <button
                  data-testid={`button-request-${m.slug}`}
                  onClick={() => {
                    setRequested(r => ({ ...r, [m.slug]: true }));
                    toast('Ask your organization owner or administrator to add this tool under Tool access.', 'success');
                  }}
                  style={{
                    flex: 1, minHeight: 44, padding: '8px 14px', borderRadius: 8,
                    border: `1px solid ${colors.accentPurple}`, background: 'transparent',
                    color: colors.accentPurple, fontSize: 13, fontWeight: 600,
                    cursor: 'pointer',
                    display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6,
                  }}
                >
                  <Lock size={12} aria-hidden="true" /> {sent ? 'Access instructions shown' : 'How to get access'}
                </button>
              );
            }
            return (
              <button
                data-testid={`button-disabled-${m.slug}`}
                disabled
                title={reason ? reason.replace(/_/g, ' ') : 'This app is currently unavailable'}
                style={{
                  flex: 1, minHeight: 44, padding: '8px 14px', borderRadius: 8, border: `1px solid ${colors.border}`,
                  background: 'transparent', color: colors.textMuted, fontSize: 13, cursor: 'not-allowed',
                }}
              >Unavailable</button>
            );
          })()}
        </div>
      </div>
    );
  };

  if (loading) {
    return (
      <div style={{ padding: 32, color: colors.textMuted, fontSize: 14 }} data-testid="apps-loading">
        Loading the tool catalog…
      </div>
    );
  }

  return (
    <div className="ops-page" style={{ maxWidth: 1200,minWidth:0 }} data-testid="apps-page">
      <LunchBreakEntry />
      <PageHeader
        eyebrow="Workspace"
        title="Browse tools"
        description="Find the OperatorOS tool that matches the work you need to complete. Each card shows availability and the exact next step for this organization."
      />

      <section aria-label="Explore OperatorOS applications" style={{display:'grid',gridTemplateColumns:'minmax(0,1fr) minmax(80px,140px)',alignItems:'center',gap:12,padding:14,border:'1px solid '+colors.border,borderRadius:12,background:colors.bgSecondary,marginBottom:18}}><div><strong style={{color:colors.text,fontSize:17}}>Find the right tool for the job.</strong><p style={{margin:'6px 0 0',fontSize:13,color:colors.textMuted,lineHeight:1.45}}>Browse by category or availability. Each tool uses its own approved brand artwork and shows your current access separately.</p></div><img src="/app-brand/operatoros-thumbnail.webp" width={140} height={79} alt="" loading="lazy" decoding="async" style={{width:'100%',height:'auto',borderRadius:8,objectFit:'cover'}}/></section>

      {loadError && (
        <div style={{ marginBottom: 24 }}>
          <ErrorState
            title="Tools could not be loaded"
            description="Your access has not changed. Check your connection, then try loading the list again."
            action={<button type="button" onClick={() => void load()} style={{ minHeight: 44, padding: '8px 14px', borderRadius: 8, border: `1px solid ${colors.border}`, background: colors.bgHover, color: colors.text, cursor: 'pointer', fontWeight: 700 }}>Reload tools</button>}
          />
        </div>
      )}

      {/* Search + category pills */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', marginBottom: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, background: colors.bgSecondary, border: `1px solid ${colors.border}`, borderRadius: 8, padding: '6px 10px', flex: '1 1 240px', maxWidth: 360, minWidth: 0 }}>
          <Search size={16} color={colors.textDim} aria-hidden="true" />
          <label className="ops-visually-hidden" htmlFor="marketplace-search">Search tools</label>
          <input
            id="marketplace-search"
            type="search"
            data-testid="input-marketplace-search"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search by tool or outcome"
            style={{ flex: 1,minWidth:0,minHeight:44, background: 'transparent', border: 'none', color: colors.text, fontSize: 13, outline: 'none' }}
          />
        </div>
        <div role="group" aria-label="Tool category" style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', minWidth: 0 }}>
          <Filter size={14} color={colors.textDim} aria-hidden="true" />
          {categories.map(c => {
            const isActive = activeCategory === c;
            return (
              <button
                key={c}
                data-testid={`pill-category-${c}`}
                onClick={() => setActiveCategory(c)}
                aria-pressed={isActive}
                style={{
                  minHeight: 44, padding: '6px 12px', borderRadius: 999, fontSize: 12, cursor: 'pointer',
                  border: `1px solid ${isActive ? colors.accent : colors.border}`,
                  background: isActive ? `${colors.accent}22` : 'transparent',
                  color: isActive ? colors.accent : colors.textMuted, fontWeight: 600,
                  textTransform: 'capitalize',
                }}
              >{c === 'all' ? 'All categories' : humanize(c)}</button>
            );
          })}
        </div>
      </div>

      {/* Availability / status filter chips */}
      <div role="group" aria-label="Tool availability" style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', marginBottom: 20 }}>
        {statusFilters.map(f => {
          const isActive = statusFilter === f;
          const labels: Record<StatusFilter, string> = {
            all: 'All', installed: 'Installed', available: 'Available',
            addons: 'Add-ons', beta: 'Beta', coming_soon: 'Planned',
          };
          return (
            <button
              key={f}
              data-testid={`pill-status-${f}`}
              onClick={() => setStatusFilter(f)}
              aria-pressed={isActive}
              style={{
                minHeight: 44, padding: '6px 12px', borderRadius: 7, fontSize: 12, cursor: 'pointer',
                border: `1px solid ${isActive ? colors.accentPurple : colors.border}`,
                background: isActive ? `${colors.accentPurple}22` : 'transparent',
                color: isActive ? colors.accentPurple : colors.textMuted, fontWeight: 600,
              }}
            >{labels[f]}</button>
          );
        })}
      </div>

      <p role="status" aria-live="polite" style={{ margin: '-8px 0 18px', color: colors.textDim, fontSize: 12 }}>
        {filtered.length} {filtered.length === 1 ? 'tool' : 'tools'} shown
      </p>

      {filtered.length === 0 && (
        <div data-testid="marketplace-empty">
          <EmptyState
            title="No tools match your filters"
            description="Try a broader search, choose another category, or show all availability states. Your current tool access has not changed."
            action={(
              <button
                type="button"
                onClick={() => { setSearch(''); setActiveCategory('all'); setStatusFilter('all'); }}
                style={{ minHeight: 44, padding: '8px 14px', borderRadius: 8, border: `1px solid ${colors.border}`, background: colors.bgHover, color: colors.text, cursor: 'pointer', fontWeight: 700 }}
              >
                Clear all filters
              </button>
            )}
          />
        </div>
      )}

      {/* Task #115: cards grouped under platform component headings,
          ordered by component `ord`. */}
      {groupedSections.map(section => (
        <section key={section.slug} data-testid={`component-section-${section.slug}`} style={{ marginBottom: 32 }}>
          <h2
            data-testid={`component-heading-${section.slug}`}
            style={{
              fontSize: 13, fontWeight: 700, color: colors.textMuted,
              textTransform: 'uppercase', letterSpacing: '0.06em',
              margin: '0 0 14px',
            }}
          >
            {section.name}
          </h2>
          <div style={{
            display: 'grid', gap: 16,
            gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 280px), 1fr))',
          }}>
            {section.modules.map(renderCard)}
          </div>
        </section>
      ))}
      <IndependentToolsCatalog />
    </div>
  );
}
