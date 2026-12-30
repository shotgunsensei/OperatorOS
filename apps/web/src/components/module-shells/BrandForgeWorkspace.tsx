'use client';

import CoreSuiteSection from './CoreSuiteSection';
import SharedCustomerPicker from './SharedCustomerPicker';

import React, { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { BarChart3, CalendarDays, Copy, Download, LayoutDashboard, Megaphone, Palette, Plus, Settings, Sparkles, Trash2, Users, Gift, LayoutTemplate, PlugZap, FileText, Activity, ShieldCheck, ArrowRight, ClipboardList, Clock3, AlertCircle } from 'lucide-react';
import { getActiveTenantId,moduleShellApi, type BrandForgeBrand, type BrandForgeCalendarItem, type BrandForgeCampaign, type BrandForgeCopyAsset, type BrandForgeGeneration, type BrandForgePersona } from '@/lib/auth';
import { cardStyle, fontSize, radius, semantic, space } from '@/lib/design-tokens';
import { ShellWorkspaceBadge } from './ShellChrome';
import { BrandForgeCompletePanel, type BrandForgeCompleteTab } from './BrandForgeCompletePanels';
import CoreSuiteWorkdayBrief from './CoreSuiteWorkdayBrief';
import { buildBrandForgeWorkflowFocus } from '@/lib/companion-workflow';
import BrandSvgConceptExporter from './BrandSvgConceptExporter';
import BrandForgeCreativeHandoff from './BrandForgeCreativeHandoff';
import BrandForgeTaskWorkday from './BrandForgeTaskWorkday';
import BrandForgeLandingDraftDesk from './BrandForgeLandingDraftDesk';
import BrandForgeCalendarWorkbench from './BrandForgeCalendarWorkbench';
import OutcomeWorkflowAction from './OutcomeWorkflowAction';
import quality from './CreativeWorkspaceQuality.module.css';
import { useAuth } from '@/components/AuthProvider';
import { ErrorState } from '@/components/ExperiencePrimitives';

type Tab = 'dashboard' | 'brands' | 'personas' | 'offers' | 'campaigns' | 'copy-studio' | 'calendar' | 'analytics' | 'ai-workflows' | 'strategy' | 'templates' | 'integrations' | 'reports' | 'activity' | 'admin' | 'settings';
const tabs: Array<{ id: Tab; label: string; Icon: typeof LayoutDashboard }> = [
  { id: 'dashboard', label: 'Dashboard', Icon: LayoutDashboard },
  { id: 'brands', label: 'Brand Kits', Icon: Palette },
  { id: 'personas', label: 'Personas', Icon: Users },
  { id: 'offers', label: 'Offers', Icon: Gift },
  { id: 'campaigns', label: 'Campaigns', Icon: Megaphone },
  { id: 'copy-studio', label: 'Copy Studio', Icon: Copy },
  { id: 'calendar', label: 'Calendar', Icon: CalendarDays },
  { id: 'analytics', label: 'Analytics', Icon: BarChart3 },
  { id: 'ai-workflows', label: 'AI Workflows', Icon: Sparkles },
  { id: 'strategy', label: 'Guided Strategy', Icon: Sparkles },
  { id: 'templates', label: 'Templates', Icon: LayoutTemplate },
  { id: 'integrations', label: 'Integrations', Icon: PlugZap },
  { id: 'reports', label: 'Reports', Icon: FileText },
  { id: 'activity', label: 'Activity', Icon: Activity },
  { id: 'admin', label: 'Plan & Security', Icon: ShieldCheck },
  { id: 'settings', label: 'Settings', Icon: Settings },
];

const inputStyle: React.CSSProperties = {
  width: '100%',
  border: `1px solid ${semantic.border}`,
  background: semantic.bgPanel,
  color: semantic.text,
  borderRadius: radius.sm,
  padding: '10px 12px',
  font: 'inherit',
  boxSizing: 'border-box',
};
const buttonStyle: React.CSSProperties = {
  border: 0,
  borderRadius: radius.sm,
  background: 'linear-gradient(135deg,#7c3aed,#be185d)',
  color: '#fff',
  fontWeight: 700,
  padding: '10px 15px',
  cursor: 'pointer',
};
const subtleButton: React.CSSProperties = {
  ...buttonStyle,
  background: semantic.bgPanel,
  color: semantic.text,
  border: `1px solid ${semantic.border}`,
};

function errorText(error: any) {
  return error?.error || error?.message || 'BrandForgeOS request failed';
}

function isMeaningfulCampaignBrief(value: string | null | undefined) {
  const text = value?.trim() || '';
  return text.length >= 3 && !/^(?:n\/?a|none|tbd|unknown|later|not sure)$/iu.test(text);
}

function uniqueKey(prefix: string) {
  return `${prefix}:${Date.now()}:${crypto.randomUUID()}`;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

function campaignRoute(path?: string): { requested: boolean; id: string | null } {
  const raw = path || '';
  if (/^[a-z][a-z0-9+.-]*:/iu.test(raw) || raw.startsWith('//') || /[\u0000-\u001f\u007f]/u.test(raw)) {
    return { requested: false, id: null };
  }
  const clean = raw.split(/[?#]/u, 1)[0].replace(/^\/modules\/brandforgeos\/?/u, '/');
  const segments = clean.split('/').filter(Boolean);
  if (segments[0] !== 'campaigns') return { requested: false, id: null };
  if (segments.length === 1) return { requested: false, id: null };
  const candidate = segments.length === 2 ? segments[1] : '';
  return { requested: true, id: UUID_PATTERN.test(candidate) ? candidate : null };
}

async function getCampaignById(id: string, tenantKey?: string): Promise<BrandForgeCampaign> {
  const response = await fetch(`/api/modules/brandforgeos/campaigns/${encodeURIComponent(id)}`, {
    credentials: 'include',
    headers: tenantKey ? { 'X-Tenant-Id': tenantKey } : undefined,
  });
  const body = await response.json().catch(() => ({ error: 'The requested campaign could not be loaded.' }));
  if (!response.ok) throw { status: response.status, ...body };
  return body as BrandForgeCampaign;
}

function tabFromRoute(routePath?: string): Tab {
  const root = (routePath || '/').split('/').filter(Boolean)[0] || 'dashboard';
  const aliases: Record<string, Tab> = { content:'copy-studio', assets:'copy-studio', approvals:'campaigns', onboarding:'settings', pricing:'admin', legal:'admin', privacy:'admin', terms:'admin', activity:'activity', home:'dashboard', login:'dashboard', reports:'reports', integrations:'integrations', 'ai-workflows':'ai-workflows', analytics:'analytics', calendar:'calendar', brands:'brands', campaigns:'campaigns' };
  return aliases[root] ?? (tabs.some(item => item.id === root) ? root as Tab : 'dashboard');
}

export default function BrandForgeWorkspace({ routePath, tenantKey, embedded = false, hrefFor = path => path, canWrite = false, canAdmin = false }: { routePath?: string; tenantKey?: string; embedded?: boolean; hrefFor?: (path: string) => string; canWrite?: boolean; canAdmin?: boolean }) {
  const router = useRouter();
  const requestedCampaign = useMemo(() => campaignRoute(routePath), [routePath]);
  const [tab, setTab] = useState<Tab>(() => tabFromRoute(routePath));
  const [dashboard, setDashboard] = useState<any>(null);
  const [brands, setBrands] = useState<BrandForgeBrand[]>([]);
  const [personas, setPersonas] = useState<BrandForgePersona[]>([]);
  const [campaigns, setCampaigns] = useState<BrandForgeCampaign[]>([]);
  const [copyAssets, setCopyAssets] = useState<BrandForgeCopyAsset[]>([]);
  const [calendar, setCalendar] = useState<BrandForgeCalendarItem[]>([]);
  const [generations, setGenerations] = useState<BrandForgeGeneration[]>([]);
  const [provider, setProvider] = useState<{ name: string; configured: boolean }>({
    name: 'disabled',
    configured: false,
  });
  const [workspace, setWorkspace] = useState<any>({
    completed: false,
    profile: { goals: [], channels: [] },
    version: 0,
  });
  const [completeData, setCompleteData] = useState<Record<string, any>>({});
  const [calendarMonth, setCalendarMonth] = useState(() => calendarMonthInLocalTime(new Date()));
  const [loading, setLoading] = useState(true);
  const [loadedTab, setLoadedTab] = useState<Tab | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (tab === 'dashboard') {
        const [dash, campaignRows, calendarRows] = await Promise.all([moduleShellApi.brandforgeos.dashboard(), moduleShellApi.brandforgeos.listCampaigns(), moduleShellApi.brandforgeos.listCalendar()]);
        setDashboard(dash); setCampaigns(campaignRows.campaigns); setCalendar(calendarRows.calendarItems);
      } else if (tab === 'brands') {
        setBrands((await moduleShellApi.brandforgeos.listBrands()).brands);
      } else if (tab === 'personas') {
        setPersonas((await moduleShellApi.brandforgeos.listPersonas()).personas);
      } else if (tab === 'campaigns') {
        if (requestedCampaign.requested && !requestedCampaign.id) {
          throw new Error('This campaign link is invalid. Open Campaigns and choose a saved campaign.');
        }
        const [campaignRows, brandRows, personaRows, exactCampaign] = await Promise.all([
          moduleShellApi.brandforgeos.listCampaigns(),
          moduleShellApi.brandforgeos.listBrands(),
          moduleShellApi.brandforgeos.listPersonas(),
          requestedCampaign.id ? getCampaignById(requestedCampaign.id, tenantKey) : Promise.resolve(null),
        ]);
        setCampaigns(exactCampaign && !campaignRows.campaigns.some(item => item.id === exactCampaign.id)
          ? [exactCampaign, ...campaignRows.campaigns]
          : campaignRows.campaigns);
        setBrands(brandRows.brands); setPersonas(personaRows.personas);
      } else if (tab === 'copy-studio') {
        const [copyRows, brandRows, campaignRows, generationRows] = await Promise.all([moduleShellApi.brandforgeos.listCopyAssets(), moduleShellApi.brandforgeos.listBrands(), moduleShellApi.brandforgeos.listCampaigns(), moduleShellApi.brandforgeos.listGenerations()]);
        setCopyAssets(copyRows.copyAssets); setBrands(brandRows.brands); setCampaigns(campaignRows.campaigns); setGenerations(generationRows.generations); setProvider(generationRows.provider);
      } else if (tab === 'calendar') {
        const [calendarRows, brandRows, campaignRows, copyRows] = await Promise.all([moduleShellApi.brandforgeos.listCalendar(), moduleShellApi.brandforgeos.listBrands(), moduleShellApi.brandforgeos.listCampaigns(), moduleShellApi.brandforgeos.listCopyAssets()]);
        setCalendar(calendarRows.calendarItems); setBrands(brandRows.brands); setCampaigns(campaignRows.campaigns); setCopyAssets(copyRows.copyAssets);
      } else if (tab === 'analytics') {
        const [dash, campaignRows, recommendationRows] = await Promise.all([moduleShellApi.brandforgeos.dashboard(), moduleShellApi.brandforgeos.listCampaigns(), moduleShellApi.brandforgeos.listRecommendations()]);
        setDashboard(dash); setCampaigns(campaignRows.campaigns); setCompleteData(current => ({ ...current, recommendations: recommendationRows.recommendations }));
      } else if (tab === 'ai-workflows') {
        const [generationRows, brandRows, campaignRows, contract] = await Promise.all([moduleShellApi.brandforgeos.listGenerations(), moduleShellApi.brandforgeos.listBrands(), moduleShellApi.brandforgeos.listCampaigns(), moduleShellApi.brandforgeos.productContract()]);
        setGenerations(generationRows.generations); setProvider(generationRows.provider); setBrands(brandRows.brands); setCampaigns(campaignRows.campaigns); setCompleteData(current => ({ ...current, contract }));
      } else if (tab === 'settings') {
        setWorkspace(await moduleShellApi.brandforgeos.workspace());
      } else {
        const contract = await moduleShellApi.brandforgeos.productContract();
        if (tab === 'offers') {
          const [product, rows, recommendations] = await Promise.all([moduleShellApi.brandforgeos.productOverview(), moduleShellApi.brandforgeos.listOffers(), moduleShellApi.brandforgeos.listRecommendations()]);
          setCompleteData({ contract, product, offers: rows.offers, recommendations: recommendations.recommendations });
        } else if (tab === 'strategy') {
          const [product, workflows, recommendations, leads] = await Promise.all([moduleShellApi.brandforgeos.productOverview(), moduleShellApi.brandforgeos.listWorkflows(), moduleShellApi.brandforgeos.listRecommendations(), moduleShellApi.brandforgeos.listLeads()]);
          setCompleteData({ contract, product, workflows: workflows.workflows, recommendations: recommendations.recommendations, leads: leads.leads });
        } else if (tab === 'templates') {
          const rows = await moduleShellApi.brandforgeos.listTemplates(); setCompleteData({ contract, templates: rows.templates });
        } else if (tab === 'integrations') {
          const rows = await moduleShellApi.brandforgeos.listIntegrations(); setCompleteData({ contract, integrations: rows.integrations, providerConfigurations: rows.providerConfigurations });
        } else if (tab === 'reports') {
          const [reports, exports] = await Promise.all([moduleShellApi.brandforgeos.listReports(), moduleShellApi.brandforgeos.listExports()]); setCompleteData({ contract, reports: reports.reports, exports: exports.exports });
        } else if (tab === 'activity') {
          const [activity, notifications] = await Promise.all([moduleShellApi.brandforgeos.activity(), moduleShellApi.brandforgeos.notifications()]); setCompleteData({ contract, activity: activity.activity, notifications: notifications.notifications });
        } else if (tab === 'admin') {
          const plan = await moduleShellApi.brandforgeos.planUsage(); setCompleteData({ contract, plan });
        }
      }
      setLoadedTab(tab);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [requestedCampaign.id, requestedCampaign.requested, tab, tenantKey]);

  useEffect(() => { setTab(tabFromRoute(routePath)); }, [routePath]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const sync = () => {
      const path = window.location.pathname.replace(/\/+$/, '');
      const candidate = path.split('/').filter(Boolean).at(-1) as Tab | undefined;
      const aliases: Record<string, Tab> = {
        onboarding: 'settings',
        pricing: 'admin',
        legal: 'admin',
        privacy: 'admin',
        terms: 'admin',
        home: 'dashboard',
        login: 'dashboard',
      };
      const resolved = candidate && aliases[candidate] ? aliases[candidate] : candidate;
      if (resolved && tabs.some((item) => item.id === resolved)) setTab(resolved);
    };
    sync();
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, [routePath]);

  const navigate = (next: Tab) => {
    setTab(next);
    router.push(hrefFor(next === 'dashboard' ? '/' : `/${next}`));
  };

  const openCampaign = useCallback((id: string) => {
    router.push(hrefFor(`/campaigns/${encodeURIComponent(id)}`));
  }, [hrefFor, router]);

  async function mutate(task: () => Promise<unknown>) {
    if (!canWrite) {
      setError('Your BrandForgeOS access is read-only. Ask an organization owner or administrator for edit access.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await task();
      await load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  // A recorded metric has its own exact ledger readback; a full workspace
  // reload would unmount the form and discard its verified receipt and selection.
  async function refreshAnalyticsAfterMetric(current:()=>boolean){
    if(!tenantKey||getActiveTenantId()!==tenantKey||!current())return false;
    try{
      const dash=await moduleShellApi.brandforgeos.dashboard();
      if(!current()||getActiveTenantId()!==tenantKey)return false;
      setDashboard(dash);return true;
    }catch{return false;}
  }

  return (
    <div
      id="brandforgeos-workspace"
      className={quality.workspace}
      data-testid="brandforgeos-workspace"
      data-evidence="persisted_records_only"
      tabIndex={-1}
      style={{
        minHeight: embedded ? 0 : '100vh',
        background: embedded ? 'transparent' : 'radial-gradient(circle at 80% 0%,rgba(168,85,247,.14),transparent 35%),#09070f',
        color: semantic.text,
        padding: embedded ? 0 : `0 clamp(16px, 4vw, ${space.xxl}px) ${space.xxl}px`,
      }}
    >
      {!embedded && <header
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          gap: space.lg,
          alignItems: 'flex-end',
          flexWrap: 'wrap',
          padding: `${space.xl}px 0`,
        }}
      >
        <div>
          <div
            style={{
              color: '#d946ef',
              fontSize: 12,
              fontWeight: 800,
              letterSpacing: 1.4,
              textTransform: 'uppercase',
            }}
          >
            Creative campaign operating system
          </div>
          <h1 style={{ margin: '6px 0', fontSize: 30 }}>BrandForgeOS</h1>
          <p style={{ margin: 0, color: semantic.textMuted, maxWidth: 760 }}>Build reusable brand systems, campaigns, copy, content calendars, and measurable creative performance in one workspace.</p>
        </div>
        <ShellWorkspaceBadge />
      </header>}

      {!embedded && <nav aria-label="BrandForgeOS workspace" style={{ display: 'flex', gap: 8, overflowX: 'auto', paddingBottom: space.lg }}>
        {tabs.map(({ id, label, Icon }) => (
          <button
            key={id}
            onClick={() => navigate(id)}
            aria-current={tab === id ? 'page' : undefined}
            style={{
              ...subtleButton,
              display: 'inline-flex',
              gap: 7,
              alignItems: 'center',
              whiteSpace: 'nowrap',
              borderColor: tab === id ? '#d946ef' : semantic.border,
              color: tab === id ? '#f0abfc' : semantic.textMuted,
            }}
          >
            <Icon size={15} /> {label}
          </button>
        ))}
      </nav>}

      {error && loadedTab === tab && (
        <div
          role="alert"
          style={{
            ...cardStyle,
            borderColor: semantic.accentDanger,
            color: semantic.accentDanger,
            marginBottom: space.lg,
          }}
        >
          {error}
        </div>
      )}
      {!canWrite && (
        <div role="status" data-testid="brandforgeos-read-only" style={{ ...cardStyle, borderColor: '#fbbf24', color: '#fde68a', marginBottom: space.lg }}>
          Read-only access: you can review saved brand and campaign work, but editing, approvals, generation, and retirement actions are disabled.
        </div>
      )}
      {loading ? (
        <div style={{ ...cardStyle, color: semantic.textMuted }}>Loading your creative workspace…</div>
      ) : loadedTab !== tab ? (
        <ErrorState title="Creative workspace unavailable" description={error || 'Could not load this creative workspace.'} action={<button type="button" style={subtleButton} onClick={() => void load()}>Try again</button>} />
      ) : (
        <>
          {tab === 'dashboard' && <DashboardPanel dashboard={dashboard} campaigns={campaigns} calendar={calendar} navigate={navigate} hrefFor={hrefFor} onOpenCampaign={openCampaign} onOpenCalendar={scheduledAt=>{const date=new Date(scheduledAt);if(Number.isFinite(date.getTime()))setCalendarMonth(calendarMonthInLocalTime(date));navigate('calendar');}} />}
          {tab === 'brands' && (
            <BrandsPanel
              brands={brands}
              saving={saving}
              mutate={mutate}
              canWrite={canWrite}
              onBrandSaved={savedBrand => {
                setBrands(current => current.map(item => item.id === savedBrand.id ? savedBrand : item));
              }}
            />
          )}
          {tab === 'personas' && <PersonasPanel personas={personas} saving={saving} mutate={mutate} canWrite={canWrite} />}
          {tab === 'campaigns' && <CampaignsPanel tenantId={tenantKey} campaigns={campaigns} brands={brands} personas={personas} requestedCampaignId={requestedCampaign.id} exactRoute={requestedCampaign.requested} onOpenCampaign={openCampaign} saving={saving} mutate={mutate} canWrite={canWrite} />}
          {tab === 'copy-studio' && tenantKey && <BrandForgeCreativeHandoff key={tenantKey} tenantId={tenantKey} assets={copyAssets} campaigns={campaigns} canWrite={canWrite} disabled={saving} onSaved={asset=>setCopyAssets(current=>current.map(item=>item.id===asset.id?asset:item))}/>}
          {tab === 'copy-studio' && <CopyPanel assets={copyAssets} brands={brands} campaigns={campaigns} generations={generations} saving={saving} mutate={mutate} canWrite={canWrite} />}
          {tab === 'calendar' && <CalendarPanel key={tenantKey} tenantId={tenantKey} onChanged={row=>setCalendar(current=>current.map(item=>item.id===row.id?row:item))} items={calendar} brands={brands} campaigns={campaigns} assets={copyAssets} month={calendarMonth} setMonth={setCalendarMonth} saving={saving} mutate={mutate} canWrite={canWrite} />}
          {tab === 'analytics' && <AnalyticsPanel key={tenantKey} tenantId={tenantKey} dashboard={dashboard} campaigns={campaigns} saving={saving} onMetricRecorded={refreshAnalyticsAfterMetric} canWrite={canWrite} />}
          {tab === 'ai-workflows' && <GenerationPanel generations={generations} brands={brands} campaigns={campaigns} provider={provider} contract={completeData.contract} saving={saving} mutate={mutate} canWrite={canWrite} />}
          {tab === 'settings' && <SettingsPanel workspace={workspace} saving={saving} mutate={mutate} canWrite={canWrite} />}
          {(['offers', 'strategy', 'templates', 'integrations', 'reports', 'activity', 'admin'] as BrandForgeCompleteTab[]).includes(tab as BrandForgeCompleteTab) && <BrandForgeCompletePanel tab={tab as BrandForgeCompleteTab} data={completeData} campaigns={campaigns} saving={saving} mutate={mutate} canWrite={canWrite} canAdmin={canAdmin} tenantId={tenantKey} onOfferChanged={row=>setCompleteData(current=>({...current,offers:(current.offers??[]).map((item:any)=>item.id===row.id?row:item)}))} onTemplateChanged={row=>setCompleteData(current=>({...current,templates:(current.templates??[]).map((item:any)=>item.id===row.id?row:item)}))} />}
        </>
      )}
    </div>
  );
}

function Panel({ id, title, description, children }: { id: string; title: string; description: string; children: React.ReactNode }) {
  return (
    <section id={id} data-testid={id} tabIndex={-1}>
      <h2 style={{ marginBottom: 4 }}>{title}</h2>
      <p style={{ color: semantic.textMuted, marginTop: 0 }}>{description}</p>
      {children}
    </section>
  );
}

function DashboardPanel({ dashboard, campaigns, calendar, navigate, hrefFor, onOpenCampaign, onOpenCalendar }: {
 dashboard:any;campaigns:BrandForgeCampaign[];calendar:BrandForgeCalendarItem[];navigate:(tab:Tab)=>void;hrefFor:(path:string)=>string;
 onOpenCampaign:(id:string)=>void;onOpenCalendar:(scheduledAt:string)=>void;
}) {
 const counts=dashboard?.counts??{},brief=buildBrandForgeWorkflowFocus(counts,campaigns,calendar);
 const now=Date.now(),statusOrder:Record<string,number>={review:0,producing:1,planning:2,draft:3,scheduled:4,active:5};
 const campaignStatus:Record<string,string>={draft:'Draft brief',planning:'Planning',producing:'In production',review:'Awaiting review',scheduled:'Scheduled in workspace',active:'Recorded active',completed:'Completed',archived:'Archived'};
 const open=campaigns.filter(item=>Object.hasOwn(statusOrder,item.status)).sort((a,b)=>statusOrder[a.status]-statusOrder[b.status]||String(b.updatedAt??'').localeCompare(String(a.updatedAt??'')));
 const history=campaigns.filter(item=>item.status==='completed'||item.status==='archived');
 const pendingContent=calendar.filter(item=>!['published','cancelled'].includes(item.status)&&Number.isFinite(Date.parse(item.scheduledAt))).sort((a,b)=>Date.parse(a.scheduledAt)-Date.parse(b.scheduledAt));
 const pastDue=pendingContent.filter(item=>Date.parse(item.scheduledAt)<now),upcoming=pendingContent.filter(item=>Date.parse(item.scheduledAt)>=now);
 const action={...subtleButton,minHeight:44,display:'inline-flex',alignItems:'center',justifyContent:'center',gap:7,whiteSpace:'normal' as const};
 const countCards=[
  {title:'Campaigns in review',value:open.filter(c=>c.status==='review').length,Icon:ClipboardList},
  {title:'In production',value:open.filter(c=>c.status==='producing').length,Icon:Megaphone},
  {title:'Calendar items past planned time',value:pastDue.length,Icon:AlertCircle},
  {title:'Upcoming calendar items',value:upcoming.length,Icon:CalendarDays},
 ];
 const contentCard=(item:BrandForgeCalendarItem)=> <article key={item.id} style={{borderTop:'1px solid rgba(192,132,252,.25)',paddingBlock:10,display:'grid',gap:6,minWidth:0,overflowWrap:'anywhere'}}>
  <strong>{item.title}</strong><small style={{color:semantic.textMuted}}>{new Date(item.scheduledAt).toLocaleString()} · {item.status}{item.channel?' · '+item.channel:''}</small>
  <button type="button" style={action} onClick={()=>onOpenCalendar(item.scheduledAt)}>Review scheduled item <ArrowRight aria-hidden="true" size={16}/></button>
 </article>;
 return <Panel id="brandforgeos-dashboard" title="Creative command dashboard" description="Manage saved campaigns, creative approvals and calendared deliverables. Production status and planned times are not proof of publication.">
   <section aria-label="BrandForge campaign operating desk" style={{...cardStyle,padding:0,overflow:'hidden',marginBottom:space.md,minWidth:0,overflowWrap:'anywhere'}}>
    <div style={{padding:'clamp(16px,4vw,30px)',color:'#fff',backgroundImage:'linear-gradient(90deg,rgba(25,10,41,.98),rgba(42,14,64,.84) 60%,rgba(23,9,40,.54)),url(/app-brand/brandforgeos-hero.webp)',backgroundSize:'cover',backgroundPosition:'center right'}}>
     <div style={{display:'flex',alignItems:'center',gap:10}}><span aria-hidden="true" style={{width:46,height:46,flexShrink:0,background:'center / contain no-repeat url(/app-brand/brandforgeos-mark.svg)'}}/><small style={{fontWeight:800,letterSpacing:'.1em',color:'#f0abfc'}}>BRANDFORGE OS / CAMPAIGN WORKDAY</small></div>
     <h2 style={{fontSize:'clamp(24px,4vw,34px)',margin:'9px 0'}}>From creative brief to review-ready campaign.</h2>
     <p style={{lineHeight:1.5,maxWidth:580}}>Choose a real campaign, enter its production room, and move approved work through the existing calendar. Nothing is published or charged by opening this desk.</p>
     <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
      <button type="button" style={{...buttonStyle,minHeight:44}} onClick={()=>navigate('campaigns')}>Open campaigns <ArrowRight aria-hidden="true" size={16}/></button>
      <button type="button" style={action} onClick={()=>navigate('copy-studio')}>Copy and creative assets</button>
      <button type="button" style={action} onClick={()=>navigate('calendar')}>Open calendar</button>
     </div>
    </div>
    <div style={{padding:14,display:'grid',gap:10,gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,145px),1fr))'}}>
     {countCards.map(({title,value,Icon})=><article key={title} style={{...cardStyle,padding:12,minWidth:0,overflowWrap:'anywhere'}}><Icon size={21} color="#c084fc" aria-hidden="true"/><div style={{fontSize:25,fontWeight:800}}>{value}</div><small style={{color:semantic.textMuted}}>{title} (loaded records)</small></article>)}
    </div>
   </section>
   <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,300px),1fr))',gap:space.md,marginBottom:space.lg}}>
    <section aria-label="Current campaign production" style={{...cardStyle,minWidth:0,overflowWrap:'anywhere'}}>
     <h3>Active production</h3><p style={{color:semantic.textMuted}}>Review work first, then open the exact saved campaign production room. Completed and archived records stay in history.</p>
     {open.length?open.slice(0,8).map(item=><article key={item.id} style={{paddingBlock:12,borderTop:'1px solid rgba(192,132,252,.25)',display:'grid',gap:6,minWidth:0}}>
      <div style={{display:'flex',flexWrap:'wrap',justifyContent:'space-between',gap:8}}><strong style={{minWidth:0,flex:'1 1 140px'}}>{item.name}</strong><span style={{color:item.status==='review'?'#fde68a':'#f0abfc',fontSize:12,fontWeight:700}}>{campaignStatus[item.status]}</span></div>
      <small style={{color:semantic.textMuted}}>{item.channels?.length?item.channels.join(' · '):'No channels recorded'}{item.startAt?' · '+item.startAt.slice(0,10):''}</small>
      {UUID_PATTERN.test(item.id)?<button type="button" style={action} onClick={()=>onOpenCampaign(item.id)}>Open production: {item.name}<ArrowRight aria-hidden="true" size={15}/></button>:<small>Open saved campaigns to locate this record.</small>}
     </article>):<Empty text="No current production campaigns in the loaded workspace."/>}
     {open.length>8&&<p style={{color:semantic.textMuted}}>More saved campaigns are available in Campaigns.</p>}
     {history.length>0&&<details><summary>Completed and archived campaigns ({history.length})</summary><ul>{history.slice(0,8).map(c=><li key={c.id}>{c.name} · {campaignStatus[c.status]}</li>)}</ul><button type="button" style={action} onClick={()=>navigate('campaigns')}>Browse campaign history</button></details>}
    </section>
    <section aria-label="Calendar review and upcoming content" style={{...cardStyle,minWidth:0,overflowWrap:'anywhere'}}>
     <h3>Upcoming content</h3><p style={{color:semantic.textMuted}}>Calendar records only; approval or an elapsed time does not signify that a post was delivered.</p>
     {pastDue.length>0&&<div style={{padding:10,border:'1px solid #a16207',borderRadius:8,marginBottom:12}}><strong><Clock3 aria-hidden="true" size={15}/> Past planned time / review needed</strong>{pastDue.slice(0,4).map(contentCard)}</div>}
     {upcoming.length?upcoming.slice(0,5).map(contentCard):<Empty text="No upcoming calendar items in the loaded records."/>}
     <small style={{color:semantic.textMuted}}>Published and cancelled items remain in calendar history.</small>
    </section>
   </div>
   <CoreSuiteSection title="Creative workspace totals" description="Expand the detailed counts when reviewing your workspace.">
    <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,145px),1fr))',gap:space.md}}>
      {[['Brand kits',counts.brands],['Personas',counts.personas],['Campaigns',counts.campaigns],['Copy assets',counts.copy_assets],['Calendar',counts.calendar_items],['Generations',counts.generations]].map(([label,value])=><div key={String(label)} style={cardStyle}><div style={{color:semantic.textMuted,fontSize:12}}>{label}</div><strong style={{fontSize:27}}>{value==null?'—':String(value)}</strong></div>)}
    </div>
   </CoreSuiteSection>
   <CoreSuiteSection title="Additional campaign recommendations" description="Review suggested work separately from the current saved production board.">
    <CoreSuiteWorkdayBrief moduleId="brandforgeos" eyebrow="Next best campaign actions" brief={brief} hrefFor={hrefFor}/>
   </CoreSuiteSection>
 </Panel>;
}

function BrandsPanel({ brands, saving, mutate, canWrite, onBrandSaved }: { brands: BrandForgeBrand[]; saving: boolean; mutate: (task: () => Promise<unknown>) => Promise<void>; canWrite: boolean; onBrandSaved: (brand: BrandForgeBrand) => void }) {
  const [name, setName] = useState('');
  const [directoryOrganizationId, setDirectoryOrganizationId] = useState('');
  const [description, setDescription] = useState('');
  const [tone, setTone] = useState('');
  const [headingFont, setHeadingFont] = useState('');
  const [bodyFont, setBodyFont] = useState('');
  const [guidelines, setGuidelines] = useState('');
  const [assets, setAssets] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void mutate(async () => {
      await moduleShellApi.brandforgeos.createBrand({
        directoryOrganizationId: directoryOrganizationId || null,
        name,
        description: description || null,
        voiceTone: tone || null,
        headingFont: headingFont || null,
        bodyFont: bodyFont || null,
        guidelines: guidelines || null,
        assetSummary: assets
          .split('\n')
          .map((item) => item.trim())
          .filter(Boolean),
        primaryColor: '#a855f7',
        secondaryColor: '#ec4899',
        accentColor: '#22d3ee',
      });
      setName('');
      setDirectoryOrganizationId('');
      setDescription('');
      setTone('');
      setHeadingFont('');
      setBodyFont('');
      setGuidelines('');
      setAssets('');
    });
  };
  return (
    <Panel id="brandforgeos-brands" title="Brand HQ" description="Keep brand colors, fonts, writing style, and approved assets together.">
      <CreateGrid onSubmit={submit} canWrite={canWrite}>
        <SharedCustomerPicker moduleSlug="brandforgeos" value={directoryOrganizationId} onSelect={customer => {
          setDirectoryOrganizationId(customer?.id ?? '');
          if (customer) setName(customer.name.slice(0, 120));
        }} />
        <Field label="Brand name" value={name} onChange={setName} required />
        <Field label="Voice and tone" value={tone} onChange={setTone} />
        <Field label="Heading font" value={headingFont} onChange={setHeadingFont} />
        <Field label="Body font" value={bodyFont} onChange={setBodyFont} />
        <Field label="Description" value={description} onChange={setDescription} multiline />
        <Field label="Brand guidelines" value={guidelines} onChange={setGuidelines} multiline />
        <Field label="Asset names (one per line)" value={assets} onChange={setAssets} multiline />
        <Submit saving={saving} label="Create brand system" />
      </CreateGrid>
      <CardGrid>
        {brands.length ? (
          brands.map((brand) => (
            <article key={brand.id} style={{ ...cardStyle, borderTop: `3px solid ${brand.primaryColor || '#a855f7'}` }}>
              <h3>{brand.name}</h3>
              {brand.sharedCustomer && <p style={{ color: semantic.textMuted }}>Shared customer: {brand.sharedCustomer.name}<br />{[brand.sharedCustomer.email, brand.sharedCustomer.phone].filter(Boolean).join(' / ')}</p>}
              <p style={{ color: semantic.textMuted, minHeight: 36 }}>{brand.description || 'No description recorded.'}</p>
              <div style={{ color: '#f0abfc', fontSize: 13 }}>{brand.voiceTone || 'Voice not set'}</div>
              <div style={{ color: semantic.textMuted, fontSize: 12, marginTop: 8 }}>{[brand.headingFont, brand.bodyFont].filter(Boolean).join(' / ') || 'Typography not set'}</div>
              {brand.guidelines && <p style={{ color: semantic.textMuted, fontSize: 12 }}>{brand.guidelines}</p>}
               {brand.assetSummary?.length > 0 && (
                <ul style={{ color: semantic.textMuted, fontSize: 12, paddingLeft: 18 }}>
                  {brand.assetSummary.map((asset) => (
                    <li key={asset}>{asset}</li>
                  ))}
                </ul>
               )}
              <BrandSvgConceptExporter
                brand={brand}
                onSaveLogo={async input => {
                  const saved = await moduleShellApi.brandforgeos.saveLogo(brand.id, input);
                  onBrandSaved(saved.brand);
                  return saved;
                }}
                canWrite={canWrite}
              />
              <button aria-label={`Delete ${brand.name}`} disabled={!canWrite} style={{ ...subtleButton, marginTop: 12 }} onClick={() => void mutate(() => moduleShellApi.brandforgeos.deleteBrand(brand.id))}>
                <Trash2 size={14} /> Retire
              </button>
            </article>
          ))
        ) : (
          <Empty text="No brand systems yet." />
        )}
      </CardGrid>
    </Panel>
  );
}

function PersonasPanel({ personas, saving, mutate, canWrite }: { personas: BrandForgePersona[]; saving: boolean; mutate: (task: () => Promise<unknown>) => Promise<void>; canWrite: boolean }) {
  const [name, setName] = useState('');
  const [pain, setPain] = useState('');
  const [goals, setGoals] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void mutate(async () => {
      await moduleShellApi.brandforgeos.createPersona({
        name,
        painPoints: pain || null,
        goals: goals || null,
        channels: [],
      });
      setName('');
      setPain('');
      setGoals('');
    });
  };
  return (
    <Panel id="brandforgeos-personas" title="Audience personas" description="Save the customer needs, goals, and channels that should guide every campaign and content draft.">
      <CreateGrid onSubmit={submit} canWrite={canWrite}>
        <Field label="Persona name" value={name} onChange={setName} required />
        <Field label="Pain points" value={pain} onChange={setPain} />
        <Field label="Goals" value={goals} onChange={setGoals} />
        <Submit saving={saving} label="Create persona" />
      </CreateGrid>
      <CardGrid>
        {personas.length ? (
          personas.map((persona) => (
            <article key={persona.id} style={cardStyle}>
              <h3>{persona.name}</h3>
              <p style={{ color: semantic.textMuted }}>{persona.painPoints || 'Pain points not recorded.'}</p>
              <div style={{ fontSize: 13, color: '#c4b5fd' }}>{persona.goals || 'Goals not recorded.'}</div>
              <button disabled={!canWrite} style={{ ...subtleButton, marginTop: 12 }} onClick={() => void mutate(() => moduleShellApi.brandforgeos.deletePersona(persona.id))}>
                <Trash2 size={14} /> Retire
              </button>
            </article>
          ))
        ) : (
          <Empty text="No audience personas yet." />
        )}
      </CardGrid>
    </Panel>
  );
}

function CampaignsPanel({ tenantId, campaigns, brands, personas, requestedCampaignId, exactRoute, onOpenCampaign, saving, mutate, canWrite }: { tenantId?: string; campaigns: BrandForgeCampaign[]; brands: BrandForgeBrand[]; personas: BrandForgePersona[]; requestedCampaignId: string | null; exactRoute: boolean; onOpenCampaign: (id: string) => void; saving: boolean; mutate: (task: () => Promise<unknown>) => Promise<void>; canWrite: boolean }) {
  const [name, setName] = useState('');
  const [objective, setObjective] = useState('');
  const [targetAudience, setTargetAudience] = useState('');
  const [coreMessage, setCoreMessage] = useState('');
  const [offer, setOffer] = useState('');
  const [channels, setChannels] = useState('');
  const [startAt, setStartAt] = useState('');
  const [endAt, setEndAt] = useState('');
  const [budgetDollars, setBudgetDollars] = useState('');
  const [notes, setNotes] = useState('');
  const [brandId, setBrandId] = useState('');
  const [personaId, setPersonaId] = useState('');
  const [editingId, setEditingId] = useState('');
  const [briefError, setBriefError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [production, setProduction] = useState<any>({ tasks: [], comments: [], landingPages: [] });
  const [productionLoading, setProductionLoading] = useState(false);
  const [productionError, setProductionError] = useState<string | null>(null);
  const [productionRetry, setProductionRetry] = useState(0);
  const [taskTitle, setTaskTitle] = useState('');
  const [comment, setComment] = useState('');
  const [landingTitle, setLandingTitle] = useState('');
  const [landingSlug, setLandingSlug] = useState('');
  const [headline, setHeadline] = useState('');
  const resetBrief = () => {
    setName('');
    setObjective('');
    setTargetAudience('');
    setCoreMessage('');
    setOffer('');
    setChannels('');
    setStartAt('');
    setEndAt('');
    setBudgetDollars('');
    setNotes('');
    setBrandId('');
    setPersonaId('');
    setEditingId('');
    setBriefError(null);
  };
  const editBrief = (campaign: BrandForgeCampaign) => {
    setName(campaign.name);
    setObjective(campaign.objective || '');
    setTargetAudience(campaign.targetAudience || '');
    setCoreMessage(campaign.coreMessage || '');
    setOffer(campaign.offer || '');
    setChannels(campaign.channels.join(', '));
    setStartAt(campaign.startAt?.slice(0, 10) || '');
    setEndAt(campaign.endAt?.slice(0, 10) || '');
    setBudgetDollars(campaign.budgetCents === null ? '' : (campaign.budgetCents / 100).toFixed(2));
    setNotes(campaign.notes || '');
    setBrandId(campaign.brandId || '');
    setPersonaId(campaign.personaId || '');
    setEditingId(campaign.id);
    setBriefError(null);
    document.getElementById('brandforge-campaign-brief-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setBriefError(null);
    const parsedBudget = budgetDollars.trim() === '' ? null : Number(budgetDollars);
    if (parsedBudget !== null && (!Number.isFinite(parsedBudget) || parsedBudget < 0 || Math.round(parsedBudget * 100) > 2_147_483_647)) {
      setBriefError('Budget must be a positive dollar amount below $21,474,836.47.');
      return;
    }
    if (startAt && endAt && endAt < startAt) {
      setBriefError('Campaign end date cannot be earlier than the start date.');
      return;
    }
    const parsedChannels = [...new Map(
      channels.split(/[\n,]/u).map((value) => value.trim()).filter(Boolean).map((value) => [value.toLocaleLowerCase(), value] as const),
    ).values()];
    if (parsedChannels.length > 12 || parsedChannels.some((value) => value.length > 60)) {
      setBriefError('Use no more than 12 channels, with each channel name under 60 characters.');
      return;
    }
    const input = {
      name,
      objective: objective || null,
      targetAudience: targetAudience || null,
      coreMessage: coreMessage || null,
      offer: offer || null,
      channels: parsedChannels,
      startAt: startAt || null,
      endAt: endAt || null,
      budgetCents: parsedBudget === null ? null : Math.round(parsedBudget * 100),
      notes: notes || null,
      brandId: brandId || null,
      personaId: personaId || null,
    };
    void mutate(async () => {
      if (editingId) {
        const current = campaigns.find((campaign) => campaign.id === editingId);
        if (!current) throw new Error('The campaign changed or is no longer available. Refresh and try again.');
        await moduleShellApi.brandforgeos.updateCampaign(editingId, {
          ...input,
          expectedVersion: current.version,
        });
      } else {
        await moduleShellApi.brandforgeos.createCampaign(input);
      }
      resetBrief();
    });
  };
  const next: Record<string, string | null> = {
    draft: 'planning',
    planning: 'producing',
    producing: 'review',
    review: 'scheduled',
    scheduled: 'active',
    active: 'completed',
    completed: 'archived',
    archived: null,
  };
  useEffect(() => {
    if (requestedCampaignId && campaigns.some(item => item.id === requestedCampaignId)) {
      setSelectedId(requestedCampaignId);
      return;
    }
    if (exactRoute) {
      setSelectedId('');
      return;
    }
    if (!selectedId && campaigns[0]) setSelectedId(campaigns[0].id);
  }, [campaigns, exactRoute, requestedCampaignId, selectedId]);
  useEffect(() => {
    if (!requestedCampaignId || selectedId !== requestedCampaignId) return;
    const frame = window.requestAnimationFrame(() => {
      document.getElementById(`brandforge-campaign-${requestedCampaignId}`)?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [requestedCampaignId, selectedId]);
  useEffect(() => {
    let cancelled = false;
    if (!selectedId) {
      setProduction({ tasks: [], comments: [], landingPages: [] });
      setProductionError(null);
      return;
    }
    setProduction({ tasks: [], comments: [], landingPages: [] });
    setProductionError(null);
    setProductionLoading(true);
    void moduleShellApi.brandforgeos
      .campaignProduction(selectedId)
      .then((value) => {
        if (!cancelled) setProduction(value);
      })
      .catch((error) => {
        if (!cancelled) setProductionError(errorText(error));
      })
      .finally(() => {
        if (!cancelled) setProductionLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [productionRetry, selectedId]);
  const refresh = async () => {
    if (!selectedId) return;
    setProductionError(null);
    try {
      setProduction(await moduleShellApi.brandforgeos.campaignProduction(selectedId));
    } catch (error) {
      setProductionError(errorText(error));
      throw error;
    }
  };
  const addTask = (event: FormEvent) => {
    event.preventDefault();
    if (!selectedId) return;
    void mutate(async () => {
      await moduleShellApi.brandforgeos.createCampaignTask(selectedId, {
        title: taskTitle,
        priority: 'medium',
      });
      setTaskTitle('');
      await refresh();
    });
  };
  const addComment = (event: FormEvent) => {
    event.preventDefault();
    if (!selectedId) return;
    void mutate(async () => {
      await moduleShellApi.brandforgeos.createCampaignComment(selectedId, { body: comment });
      setComment('');
      await refresh();
    });
  };
  const addLanding = (event: FormEvent) => {
    event.preventDefault();
    if (!selectedId) return;
    void mutate(async () => {
      await moduleShellApi.brandforgeos.createLandingPage(selectedId, {
        title: landingTitle,
        slug: landingSlug,
        status: 'draft',
        content: { headline },
        seo: { title: landingTitle },
      });
      setLandingTitle('');
      setLandingSlug('');
      setHeadline('');
      await refresh();
    });
  };
  return (
    <Panel id="brandforgeos-campaigns" title="Campaign production" description="Move a real campaign brief through planning, production, review, scheduling, and completion.">
      {selectedId&&campaigns.some(c=>c.id===selectedId)&&<section aria-label="Selected campaign workroom" style={{...cardStyle,marginBottom:space.md,minWidth:0,overflowWrap:'anywhere',background:'linear-gradient(120deg,#251338,#421a58)',color:'#fff'}}>
       <small style={{fontWeight:750,letterSpacing:'.08em',color:'#f0abfc'}}>SELECTED NATIVE CAMPAIGN</small><h3 style={{margin:'6px 0'}}>{campaigns.find(c=>c.id===selectedId)?.name}</h3>
       <p style={{margin:'4px 0'}}>Saved stage: {campaigns.find(c=>c.id===selectedId)?.status}. Open this exact production room to review tasks, collaboration and draft landing work.</p>
       <button type="button" style={{...buttonStyle,minHeight:44,whiteSpace:'normal'}} onClick={()=>{const target=document.getElementById('brandforge-campaign-production-'+selectedId);if(target){target.focus({preventScroll:true});target.scrollIntoView({block:'start'});}}}>Go to selected campaign production <ArrowRight aria-hidden="true" size={16}/></button>
      </section>}
      <div id="brandforge-campaign-brief-form">
        <CreateGrid onSubmit={submit} canWrite={canWrite}>
          <Field label="Campaign name" value={name} onChange={setName} required />
          <Field label="Business objective" value={objective} onChange={setObjective} required multiline />
          <Field label="Target audience" value={targetAudience} onChange={setTargetAudience} required multiline />
          <Field label="Offer" value={offer} onChange={setOffer} required multiline />
          <Field label="Core message / desired action" value={coreMessage} onChange={setCoreMessage} required multiline />
          <Field label="Channels (comma-separated)" value={channels} onChange={setChannels} required />
          <Field label="Start date" value={startAt} onChange={setStartAt} type="date" />
          <Field label="End date" value={endAt} onChange={setEndAt} type="date" />
          <Field label="Budget (USD)" value={budgetDollars} onChange={setBudgetDollars} type="number" min="0" step="0.01" />
          <Select label="Brand kit" value={brandId} onChange={setBrandId} required options={brands.map((item) => [item.id, item.name])} />
          <Select label="Persona" value={personaId} onChange={setPersonaId} options={personas.map((item) => [item.id, item.name])} />
          <Field label="Campaign notes" value={notes} onChange={setNotes} multiline />
          <Submit saving={saving} label={editingId ? 'Save campaign brief' : 'Create campaign'} />
          {editingId && <button type="button" style={subtleButton} onClick={resetBrief}>Cancel editing</button>}
        </CreateGrid>
      </div>
      {briefError && <div role="alert" style={{ ...cardStyle, borderColor: semantic.accentDanger, color: semantic.accentDanger, marginBottom: space.lg }}>{briefError}</div>}
      <CardGrid>
        {campaigns.length ? (
          campaigns.map((campaign) => (
            <article
              key={campaign.id}
              id={`brandforge-campaign-${campaign.id}`}
              data-highlighted={selectedId === campaign.id ? 'true' : undefined}
              aria-current={selectedId === campaign.id ? 'true' : undefined}
              style={{
                ...cardStyle,
                borderLeft: `3px solid ${selectedId === campaign.id ? '#22d3ee' : '#ec4899'}`,
                background: selectedId === campaign.id ? '#101d2b' : cardStyle.background,
                boxShadow: selectedId === campaign.id ? '0 0 0 3px rgba(34,211,238,.12)' : cardStyle.boxShadow,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <h3 style={{ marginTop: 0 }}>{campaign.name}</h3>
                <strong style={{ color: '#f0abfc' }}>{campaign.status}</strong>
              </div>
              <p style={{ color: semantic.textMuted }}><strong style={{ color: semantic.text }}>Objective:</strong> {campaign.objective || 'Not recorded'}</p>
              <p style={{ color: semantic.textMuted }}><strong style={{ color: semantic.text }}>Audience:</strong> {campaign.targetAudience || 'Not recorded'}</p>
              <p style={{ color: semantic.textMuted }}><strong style={{ color: semantic.text }}>Offer:</strong> {campaign.offer || 'Not recorded'}</p>
              <p style={{ color: semantic.textMuted }}><strong style={{ color: semantic.text }}>Desired action:</strong> {campaign.coreMessage || 'Not recorded'}</p>
              <p style={{ color: semantic.textMuted, fontSize: 12 }}>
                {campaign.channels.length ? campaign.channels.join(' · ') : 'No channels selected'}
                {campaign.startAt ? ` · Starts ${campaign.startAt.slice(0, 10)}` : ''}
                {campaign.endAt ? ` · Ends ${campaign.endAt.slice(0, 10)}` : ''}
                {campaign.budgetCents !== null ? ` · $${(campaign.budgetCents / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : ''}
              </p>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button style={subtleButton} onClick={() => { setSelectedId(campaign.id); onOpenCampaign(campaign.id); }}>
                  Open production
                </button>
                <button disabled={!canWrite} style={subtleButton} onClick={() => editBrief(campaign)}>
                  Edit brief
                </button>
                {next[campaign.status] && (
                  <button
                    disabled={!canWrite}
                    style={buttonStyle}
                    onClick={() =>
                      void mutate(() =>
                        moduleShellApi.brandforgeos.updateCampaign(campaign.id, {
                          expectedVersion: campaign.version,
                          status: next[campaign.status],
                        }),
                      )
                    }
                  >
                    Move to {next[campaign.status]}
                  </button>
                )}
                <button disabled={!canWrite} style={subtleButton} onClick={() => void mutate(() => moduleShellApi.brandforgeos.deleteCampaign(campaign.id))}>
                  <Trash2 size={14} /> Retire
                </button>
              </div>
            </article>
          ))
        ) : (
          <Empty text="No campaigns yet." />
        )}
      </CardGrid>
      {selectedId && (
        <div id={`brandforge-campaign-production-${selectedId}`} data-testid="brandforge-campaign-production" data-selected-campaign-id={selectedId} tabIndex={-1} style={{ ...cardStyle,marginTop:space.lg,scrollMarginTop:16,minWidth:0 }}>
          <h3>Production room · {campaigns.find((item) => item.id === selectedId)?.name}</h3>
          {(() => {
            const campaign = campaigns.find(item => item.id === selectedId);
            const brand = campaign?.brandId ? brands.find(item => item.id === campaign.brandId) : null;
            const missingBriefParts = campaign ? [
              !isMeaningfulCampaignBrief(campaign.targetAudience) ? 'target audience' : null,
              !isMeaningfulCampaignBrief(campaign.offer) ? 'offer' : null,
              !isMeaningfulCampaignBrief(campaign.coreMessage) ? 'desired action / core message' : null,
            ].filter(Boolean) as string[] : [];
            return campaign ? (
              <div style={{ marginBottom: space.lg }}>
                <OutcomeWorkflowAction
                  workflowKey="brandforgeos.campaign_to_launchkit"
                  aggregateId={campaign.id}
                  sourceVersion={campaign.version}
                  sourceDeepLink={`/modules/brandforgeos/campaigns/${campaign.id}`}
                  title="Build the complete campaign package in Deploy Ops"
                  description={`Turn “${campaign.name}” into a review-ready campaign kit using the saved brief${brand ? ` and ${brand.name} brand system` : ''}.`}
                  destinationLabel="Deploy Ops"
                  actionLabel="Review Deploy Ops package"
                  previewItems={[
                    { label: 'One Deploy Ops campaign kit', detail: 'Landing copy, ads, email/SMS, social posts, FAQ, calls to action, flyer copy, and a launch checklist.' },
                    { label: 'One saved package version', detail: 'Keeps the campaign package recoverable and ready for later comparison.' },
                    { label: 'Nine visual-production briefs', detail: 'Structured creative directions that your team can produce or hand to a designer.' },
                    { label: 'A matching Deploy Ops brand profile only when missing', detail: 'The workflow reuses an existing match; otherwise it creates one when this organization’s active access supports brand profiles.' },
                  ]}
                  confirmationText="I reviewed what will be created in Deploy Ops. This creates draft campaign items only; it does not publish ads, send messages, buy media, or deploy a website."
                  disabled={!canWrite || !brand || missingBriefParts.length > 0}
                  disabledReason={!canWrite
                    ? 'You need campaign edit access to create a Deploy Ops package.'
                    : !brand
                      ? 'Choose an active brand for this campaign before building its Deploy Ops package.'
                      : missingBriefParts.length
                        ? `Complete the ${missingBriefParts.join(', ')} before building the Deploy Ops package.`
                        : undefined}
                  testId="brandforge-deployops-handoff"
                />
              </div>
            ) : null;
          })()}
          {productionLoading ? (
            <p style={{ color: semantic.textMuted }}>Loading production history…</p>
          ) : productionError ? (
            <div role="alert" style={{ ...cardStyle, borderColor: semantic.accentDanger }}>
              <strong>Production history could not be loaded.</strong>
              <p style={{ color: semantic.textMuted }}>{productionError}</p>
              <button type="button" style={subtleButton} onClick={() => setProductionRetry((attempt) => attempt + 1)}>
                Retry production history
              </button>
            </div>
          ) : (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit,minmax(250px,1fr))',
                gap: space.md,
              }}
            >
              <section>
                <h4>Checklist</h4>
                <form onSubmit={addTask} aria-disabled={!canWrite} style={{ display: 'flex', gap: 8 }}>
                  <fieldset disabled={!canWrite} style={{ border: 0, padding: 0, margin: 0, display: 'contents' }}>
                    <input aria-label="Task title" required value={taskTitle} onChange={(event) => setTaskTitle(event.target.value)} style={inputStyle} />
                    <button type="submit" disabled={saving} style={buttonStyle}>
                      Add
                    </button>
                  </fieldset>
                </form>
                {tenantId&&selectedId&&<BrandForgeTaskWorkday key={tenantId+':'+selectedId} tenantId={tenantId} campaignId={selectedId} tasks={production.tasks} canWrite={canWrite} disabled={saving} onSaved={row=>setProduction((current:any)=>({...current,tasks:current.tasks.map((task:any)=>task.id===row.id?row:task)}))}/>}
              </section>
              <section>
                <h4>Collaboration</h4>
                <form onSubmit={addComment} aria-disabled={!canWrite}>
                  <fieldset disabled={!canWrite} style={{ border: 0, padding: 0, margin: 0 }}>
                    <Field label="Comment" value={comment} onChange={setComment} required multiline />
                    <button type="submit" disabled={saving} style={{ ...buttonStyle, marginTop: 8 }}>
                      Post comment
                    </button>
                  </fieldset>
                </form>
                {production.comments.map((item: any) => (
                  <p
                    key={item.id}
                    style={{
                      borderTop: `1px solid ${semantic.border}`,
                      paddingTop: 9,
                      color: semantic.textMuted,
                    }}
                  >
                    {item.body}
                  </p>
                ))}
              </section>
              <section>
                <h4>Landing content</h4>
                <form onSubmit={addLanding} aria-disabled={!canWrite} style={{ display: 'grid', gap: 8 }}>
                  <fieldset disabled={!canWrite} style={{ border: 0, padding: 0, margin: 0, display: 'contents' }}>
                    <Field label="Page title" value={landingTitle} onChange={setLandingTitle} required />
                    <Field label="Page slug" value={landingSlug} onChange={setLandingSlug} required />
                    <Field label="Headline" value={headline} onChange={setHeadline} required />
                    <button type="submit" disabled={saving} style={buttonStyle}>
                      Save draft
                    </button>
                  </fieldset>
                </form>
                {tenantId&&<BrandForgeLandingDraftDesk key={tenantId+':'+selectedId} tenantId={tenantId} campaignId={selectedId} pages={production.landingPages} canWrite={canWrite} disabled={saving} onSaved={page=>setProduction((current:any)=>({...current,landingPages:current.landingPages.map((row:any)=>row.id===page.id?page:row)}))}/> }
                {production.landingPages.filter((page:any)=>!tenantId||page.status!=='draft').map((page: any) => (
                  <div key={page.id} style={{ borderTop: `1px solid ${semantic.border}`, padding: '9px 0' }}>
                    <strong>{page.title}</strong>
                    <div style={{ color: semantic.textMuted, fontSize: 12 }}>
                      /{page.slug} · {page.status}
                    </div>
                  </div>
                ))}
              </section>
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}

function CopyPanel({ assets, brands, campaigns, generations, saving, mutate, canWrite }: { assets: BrandForgeCopyAsset[]; brands: BrandForgeBrand[]; campaigns: BrandForgeCampaign[]; generations: BrandForgeGeneration[]; saving: boolean; mutate: (task: () => Promise<unknown>) => Promise<void>; canWrite: boolean }) {
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [campaignId, setCampaignId] = useState('');
  const [brandId, setBrandId] = useState('');
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void mutate(async () => {
      await moduleShellApi.brandforgeos.createCopyAsset({
        title,
        content,
        copyType: 'marketing_copy',
        campaignId: campaignId || null,
        brandId: brandId || null,
        status: 'draft',
      });
      setTitle('');
      setContent('');
    });
  };
  const generatedVariants = useMemo(() => generations.flatMap((generation) => (generation.generationType === 'copy' && Array.isArray(generation.output.variants) ? (generation.output.variants as any[]).map((variant) => ({ generation, variant })) : [])), [generations]);
  return (
    <Panel id="brandforgeos-copy" title="Copy studio" description="Create, review, approve, and export reusable copy. Each version keeps enough creation detail for the team to understand how it was made.">
      <CreateGrid onSubmit={submit} canWrite={canWrite}>
        <Field label="Title" value={title} onChange={setTitle} required />
        <Field label="Copy content" value={content} onChange={setContent} required multiline />
        <Select label="Campaign" value={campaignId} onChange={setCampaignId} options={campaigns.map((item) => [item.id, item.name])} />
        <Select label="Brand kit" value={brandId} onChange={setBrandId} options={brands.map((item) => [item.id, item.name])} />
        <Submit saving={saving} label="Save copy asset" />
      </CreateGrid>
      {generatedVariants.length > 0 && (
        <div style={{ ...cardStyle, marginBottom: space.lg }}>
          <h3>Unsaved generated variants</h3>
          {generatedVariants.slice(0, 3).map(({ generation, variant }, index) => (
            <div key={`${generation.id}-${index}`} style={{ borderTop: `1px solid ${semantic.border}`, padding: '10px 0' }}>
              <strong>{variant.title}</strong>
              <p style={{ color: semantic.textMuted, whiteSpace: 'pre-wrap' }}>{variant.content}</p>
              <button
                disabled={!canWrite}
                style={subtleButton}
                onClick={() =>
                  void mutate(() =>
                    moduleShellApi.brandforgeos.createCopyAsset({
                      title: variant.title,
                      content: variant.content,
                      copyType: 'generated_copy',
                      generationId: generation.id,
                      brandId: generation.brandId,
                      campaignId: generation.campaignId,
                      status: 'draft',
                    }),
                  )
                }
              >
                Save as copy asset
              </button>
            </div>
          ))}
        </div>
      )}
      {compareIds.length > 0 && (
        <div data-testid="brandforge-copy-compare" style={{ ...cardStyle, marginBottom: space.lg }}>
          <h3>Compare saved copy ({compareIds.length}/2)</h3>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit,minmax(250px,1fr))',
              gap: space.md,
            }}
          >
            {compareIds
              .map((id) => assets.find((asset) => asset.id === id))
              .filter(Boolean)
              .map((asset) => (
                <article key={asset!.id}>
                  <strong>{asset!.title}</strong>
                  <p style={{ color: semantic.textMuted, whiteSpace: 'pre-wrap' }}>{asset!.content}</p>
                </article>
              ))}
          </div>
        </div>
      )}
      <CardGrid>
        {assets.length ? (
          assets.map((asset) => (
            <article key={asset.id} style={{ ...cardStyle, borderColor: asset.favorite ? '#f472b6' : semantic.border }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <h3 style={{ marginTop: 0 }}>
                  {asset.favorite ? '★ ' : ''}
                  {asset.title}
                </h3>
                <strong style={{ color: '#c4b5fd' }}>{asset.status}</strong>
              </div>
              <p style={{ color: semantic.textMuted, whiteSpace: 'pre-wrap' }}>{asset.content}</p>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
                {Object.entries(asset.scores || {}).map(([label, value]) => (
                  <span
                    key={label}
                    style={{
                      padding: '4px 7px',
                      borderRadius: 999,
                      background: 'rgba(168,85,247,.12)',
                      color: '#e9d5ff',
                      fontSize: 11,
                    }}
                  >
                    {label}: {String(value)}
                  </span>
                ))}
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  disabled={!canWrite}
                  style={subtleButton}
                  onClick={() =>
                    void mutate(() =>
                      moduleShellApi.brandforgeos.updateCopyAsset(asset.id, {
                        expectedVersion: asset.version,
                        favorite: !asset.favorite,
                      }),
                    )
                  }
                >
                  {asset.favorite ? 'Remove favorite' : 'Favorite'}
                </button>
                <button style={subtleButton} aria-pressed={compareIds.includes(asset.id)} onClick={() => setCompareIds((current) => (current.includes(asset.id) ? current.filter((id) => id !== asset.id) : [...current.slice(-1), asset.id]))}>
                  {compareIds.includes(asset.id) ? 'Remove compare' : 'Compare'}
                </button>
                <button disabled={!canWrite} style={subtleButton} onClick={() => void mutate(() => moduleShellApi.brandforgeos.deleteCopyAsset(asset.id))}>
                  <Trash2 size={14} /> Retire
                </button>
              </div>
            </article>
          ))
        ) : (
          <Empty text="No copy assets yet." />
        )}
      </CardGrid>
    </Panel>
  );
}

function calendarMonthInLocalTime(date: Date) {
  return String(date.getFullYear()).padStart(4, '0') + '-' + String(date.getMonth() + 1).padStart(2, '0');
}

function CalendarPanel({ tenantId, onChanged, items, brands, campaigns, assets, month, setMonth, saving, mutate, canWrite }: { tenantId?: string; onChanged: (row:BrandForgeCalendarItem)=>void; items: BrandForgeCalendarItem[]; brands: BrandForgeBrand[]; campaigns: BrandForgeCampaign[]; assets: BrandForgeCopyAsset[]; month: string; setMonth: (value: string) => void; saving: boolean; mutate: (task: () => Promise<unknown>) => Promise<void>; canWrite: boolean }) {
  const [title, setTitle] = useState('');
  const [date, setDate] = useState('');
  const [campaignId, setCampaignId] = useState('');
  const [copyAssetId, setCopyAssetId] = useState('');
  const [channel, setChannel] = useState('');
  const [view, setView] = useState<'month' | 'list'>('month');
  const [statusFilter, setStatusFilter] = useState('all');
  const [channelFilter, setChannelFilter] = useState('all');
  const [onlyOverdue, setOnlyOverdue] = useState(false);
  const [publicationDrafts, setPublicationDrafts] = useState<Record<string, { reference: string; confirmed: boolean }>>({});
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void mutate(async () => {
      const scheduledMonth = date.slice(0, 7);
      await moduleShellApi.brandforgeos.createCalendar({
        title,
        scheduledAt: new Date(date).toISOString(),
        itemType: 'content',
        channel: channel || null,
        campaignId: campaignId || null,
        copyAssetId: copyAssetId || null,
        brandId: brands[0]?.id || null,
        status: 'scheduled',
      });
      setMonth(scheduledMonth);
      setTitle('');
      setDate('');
      setChannel('');
    });
  };
  const now = Date.now();
  const isOverdue = (item: BrandForgeCalendarItem) => Date.parse(item.scheduledAt) < now && !['published', 'cancelled'].includes(item.status);
  const matching = items.filter((item) => (statusFilter === 'all' || item.status === statusFilter) && (channelFilter === 'all' || item.channel === channelFilter));
  const overdue = matching.filter(isOverdue);
  const filtered = (onlyOverdue ? overdue : matching).sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt));
  const channels = Array.from(new Set(items.map((item) => item.channel).filter(Boolean))) as string[];
  const first = new Date(`${month}-01T00:00:00`);
  const daysInMonth = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const monthItems = filtered.filter((item) => calendarMonthInLocalTime(new Date(item.scheduledAt)) === month);
  return (
    <Panel id="brandforgeos-calendar" title="Content calendar" description="Plan in month or list view, filter the schedule, and surface overdue campaign work from the dates your team saved.">
      {tenantId && <BrandForgeCalendarWorkbench tenantId={tenantId} rows={items} campaigns={campaigns} assets={assets} canWrite={canWrite} disabled={saving} onChanged={row=>{
        onChanged(row);
        setMonth(calendarMonthInLocalTime(new Date(row.scheduledAt)));
        setPublicationDrafts(current=>{const next={...current};delete next[row.id];return next;});
      }} />}
      <CreateGrid onSubmit={submit} canWrite={canWrite}>
        <Field label="Deliverable title" value={title} onChange={setTitle} required />
        <label style={{ color: semantic.textMuted, fontSize: 12 }}>
          Scheduled time
          <input aria-label="Scheduled time" type="datetime-local" required value={date} onChange={(event) => setDate(event.target.value)} style={{ ...inputStyle, marginTop: 5 }} />
        </label>
        <Field label="Channel" value={channel} onChange={setChannel} />
        <Select label="Campaign" value={campaignId} onChange={setCampaignId} options={campaigns.map((item) => [item.id, item.name])} />
        <Select label="Copy asset" value={copyAssetId} onChange={setCopyAssetId} options={assets.map((item) => [item.id, item.title])} />
        <Submit saving={saving} label="Schedule content" />
      </CreateGrid>
      <div
        style={{
          ...cardStyle,
          display: 'flex',
          gap: 8,
          flexWrap: 'wrap',
          alignItems: 'end',
          marginBottom: space.md,
        }}
      >
        <button style={view === 'month' ? buttonStyle : subtleButton} onClick={() => setView('month')}>
          Month
        </button>
        <button style={view === 'list' ? buttonStyle : subtleButton} onClick={() => setView('list')}>
          List
        </button>
        <button type="button" style={onlyOverdue ? buttonStyle : subtleButton} aria-pressed={onlyOverdue}
          onClick={() => { setOnlyOverdue((current) => !current); if (!onlyOverdue) setView('list'); }}>
          Overdue ({overdue.length})
        </button>
        <label style={{ color: semantic.textMuted, fontSize: 12 }}>
          Status
          <select aria-label="Calendar status filter" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} style={{ ...inputStyle, marginTop: 4 }}>
            <option value="all">All</option>
            {['idea', 'draft', 'review', 'scheduled', 'published', 'cancelled'].map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
        </label>
        <label style={{ color: semantic.textMuted, fontSize: 12 }}>
          Channel
          <select aria-label="Calendar channel filter" value={channelFilter} onChange={(event) => setChannelFilter(event.target.value)} style={{ ...inputStyle, marginTop: 4 }}>
            <option value="all">All</option>
            {channels.map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
        </label>
        {view === 'month' && (
          <label style={{ color: semantic.textMuted, fontSize: 12 }}>
            Month
            <input aria-label="Calendar month" type="month" value={month} onChange={(event) => { if (event.target.value) setMonth(event.target.value); }} style={{ ...inputStyle, marginTop: 4 }} />
          </label>
        )}
      </div>
      {view === 'month' ? (
        <div data-testid="brandforge-calendar-month">
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(7,minmax(0,1fr))',
              gap: 4,
              color: semantic.textMuted,
              fontSize: 11,
              textAlign: 'center',
            }}
          >
            {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day) => (
              <strong key={day}>{day}</strong>
            ))}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7,minmax(0,1fr))', gap: 4 }}>
            {Array.from({ length: first.getDay() }, (_, index) => (
              <div key={`blank-${index}`} />
            ))}
            {Array.from({ length: daysInMonth }, (_, index) => index + 1).map((day) => {
              const rows = monthItems.filter((item) => new Date(item.scheduledAt).getDate() === day);
              return (
                <article
                  key={day}
                  style={{
                    minHeight: 82,
                    padding: 7,
                    border: `1px solid ${semantic.border}`,
                    borderRadius: radius.sm,
                    background: semantic.bgPanel,
                    overflow: 'hidden',
                  }}
                >
                  <strong style={{ fontSize: 11 }}>{day}</strong>
                  {rows.slice(0, 3).map((item) => (
                    <div
                      key={item.id}
                      title={item.title}
                      style={{
                        color: isOverdue(item) ? semantic.accentDanger : '#e9d5ff',
                        fontSize: 10,
                        marginTop: 4,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {item.title}
                    </div>
                  ))}
                </article>
              );
            })}
          </div>
        </div>
      ) : (
        <div data-testid="brandforge-calendar-list" style={{ display: 'grid', gap: space.sm }}>
          {filtered.length ? (
            filtered.map((item) => (
              <article
                key={item.id}
                style={{
                  ...cardStyle,
                  display: 'flex',
                  justifyContent: 'space-between',
                  gap: space.md,
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  borderColor: isOverdue(item) ? semantic.accentDanger : semantic.border,
                }}
              >
                <div>
                  <strong>{item.title}</strong>
                  <div
                    style={{
                      color: isOverdue(item) ? semantic.accentDanger : semantic.textMuted,
                      fontSize: 12,
                    }}
                  >
                    {new Date(item.scheduledAt).toLocaleString()} · {item.channel || 'No channel'} · {item.status}
                    {isOverdue(item) ? ' · Overdue' : ''}
                  </div>
                </div>
                <div style={{ display: 'grid', gap: 8, minWidth: 0, width: 'min(100%, 320px)' }}>
                  {item.status === 'scheduled' && (
                    <div style={{ display: 'grid', gap: 7 }}>
                      <input
                        aria-label={`External publication reference for ${item.title}`}
                        placeholder="Published URL, post ID, or campaign receipt"
                        value={publicationDrafts[item.id]?.reference ?? ''}
                        disabled={!canWrite}
                        onChange={event => setPublicationDrafts(current => ({ ...current, [item.id]: { reference: event.target.value, confirmed: current[item.id]?.confirmed ?? false } }))}
                        style={inputStyle}
                      />
                      <label style={{ color: semantic.textMuted, fontSize: 11, display: 'flex', gap: 7, alignItems: 'flex-start' }}>
                        <input
                          type="checkbox"
                          checked={publicationDrafts[item.id]?.confirmed ?? false}
                          disabled={!canWrite}
                          onChange={event => setPublicationDrafts(current => ({ ...current, [item.id]: { reference: current[item.id]?.reference ?? '', confirmed: event.target.checked } }))}
                        />
                        I confirm this was published outside OperatorOS. Recording it here does not publish or send anything.
                      </label>
                      <button
                        disabled={!canWrite || !(publicationDrafts[item.id]?.confirmed) || (publicationDrafts[item.id]?.reference.trim().length ?? 0) < 8}
                        style={buttonStyle}
                        onClick={() => void mutate(async () => {
                          await moduleShellApi.brandforgeos.recordCalendarPublication(item.id, {
                            expectedVersion: item.version,
                            externalReference: publicationDrafts[item.id]?.reference.trim(),
                            externalPublicationConfirmed: true,
                            idempotencyKey: uniqueKey(`brandforge-publication:${item.id}`),
                          });
                          setPublicationDrafts(current => {
                            const next = { ...current };
                            delete next[item.id];
                            return next;
                          });
                        })}
                      >
                        Record external publication
                      </button>
                    </div>
                  )}
                  <button disabled={!canWrite} style={{ ...subtleButton, justifySelf: 'end' }} onClick={() => void mutate(() => moduleShellApi.brandforgeos.deleteCalendar(item.id))}>
                    <Trash2 size={14} /> Remove
                  </button>
                </div>
              </article>
            ))
          ) : (
            <Empty text="No content matches these filters." />
          )}
        </div>
      )}
    </Panel>
  );
}

function AnalyticsPanel({ tenantId,dashboard, campaigns, saving, onMetricRecorded, canWrite }: { tenantId?:string;dashboard: any; campaigns: BrandForgeCampaign[]; saving: boolean; onMetricRecorded:(current:()=>boolean)=>Promise<boolean>; canWrite: boolean }) {
  const {user,captureIdentity}=useAuth();
  const [campaignId, setCampaignId] = useState('');
  const [impressions, setImpressions] = useState('0');
  const [clicks, setClicks] = useState('0');
  const [conversions, setConversions] = useState('0');
  const [metricDate,setMetricDate]=useState(new Date().toISOString().slice(0,10)),[channel,setChannel]=useState(''),[spend,setSpend]=useState('0.00'),[revenue,setRevenue]=useState('0.00');
  const [confirmed,setConfirmed]=useState(false),[notice,setNotice]=useState(''),[metrics,setMetrics]=useState<any[]>([]),[busy,setBusy]=useState(false),[held,setHeld]=useState(false);
  const pending=useRef<{campaignId:string;body:Record<string,unknown>}|null>(null),active=useRef<AbortController|null>(null);
  const performance = dashboard?.performance ?? {};
  useEffect(()=>{active.current?.abort();active.current=null;pending.current=null;setHeld(false);setMetrics([]);setNotice('');setBusy(false);return()=>{active.current?.abort();active.current=null;};},[tenantId,user?.id]);
  const money=(raw:string)=>/^\d+(?:\.\d{1,2})?$/.test(raw)&&Number(raw)<=21474836.47?Math.round(Number(raw)*100):null;
  async function ledger(write=false){
   if(!user||!tenantId||getActiveTenantId()!==tenantId||!campaignId||active.current)return;
   const ctrl=new AbortController(),identity=captureIdentity(user),selected=campaignId;active.current=ctrl;setBusy(true);setNotice('');
   const current=()=>identity()&&getActiveTenantId()===tenantId&&!ctrl.signal.aborted;
   const endpoint='/api/modules/brandforgeos/campaigns/'+encodeURIComponent(selected)+'/metrics';
   const headers={'X-Tenant-Id':tenantId,'Content-Type':'application/json'};
   let recordedId:string|null=null;
   try{
    if(write){
     if(!canWrite||(!confirmed&&!pending.current))return;
     const cents=money(spend),income=money(revenue),nums=[impressions,clicks,conversions].map(Number);
     if(!pending.current){
      if(cents===null||income===null||!channel.trim()||!metricDate||nums.some(x=>!Number.isInteger(x)||x<0||x>2147483647)||nums[2]>nums[1]||nums[1]>nums[0])throw Error('Enter actual whole-number metrics, channel, date and dollar amounts.');
      pending.current={campaignId:selected,body:{metricDate:metricDate+'T00:00:00.000Z',channel:channel.trim(),impressions:nums[0],clicks:nums[1],conversions:nums[2],spendCents:cents,revenueCents:income,idempotencyKey:crypto.randomUUID()}};setHeld(true);
     }
     if(pending.current.campaignId!==selected)throw Error('Recover the original campaign before recording another observation.');
     const post=await fetch(endpoint,{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',headers,body:JSON.stringify(pending.current.body),signal:ctrl.signal});
     if(!current()||!post.ok)throw Error('Exact original receipt unconfirmed. Retry only the same observation.');
     const saved=await post.json(),intent=pending.current.body;
     if(!current()||saved.campaignId!==selected||typeof saved.id!=='string'||saved.channel!==intent.channel||saved.impressions!==intent.impressions||saved.clicks!==intent.clicks||saved.conversions!==intent.conversions||saved.spendCents!==intent.spendCents||saved.revenueCents!==intent.revenueCents||new Date(saved.metricDate).toISOString()!==intent.metricDate)throw Error('Exact original metric receipt unconfirmed.');
     pending.current=null;setHeld(false);setConfirmed(false);recordedId=saved.id;setNotice('Saved observed campaign metric '+saved.id+'. No provider charge or publication was made.');
    }
    const response=await fetch(endpoint,{credentials:'same-origin',cache:'no-store',redirect:'error',headers,signal:ctrl.signal});if(!response.ok||!current()||!response.headers.get('cache-control')?.includes('no-store'))throw Error('Campaign ledger unavailable.');
    const data=await response.json();if(!current()||data.campaignId!==selected||!Array.isArray(data.metrics)||data.metrics.length>100||data.metrics.some((r:any)=>r.campaignId!==selected))throw Error('Campaign ledger unavailable.');
    setMetrics(data.metrics);
    if(recordedId){const updated=await onMetricRecorded(current);if(current()&&!updated)setNotice('Saved observed campaign metric '+recordedId+'. No provider charge or publication was made. Overall totals could not be refreshed; the exact campaign ledger is still available.');}
   }catch(e){if(current())setNotice(recordedId?'Saved observed campaign metric '+recordedId+'. No provider charge or publication was made. Campaign ledger refresh unavailable; view the selected observation ledger again.':e instanceof Error?e.message:'Metric submission unconfirmed.');}finally{if(active.current===ctrl){active.current=null;setBusy(false);}}
  }
  const submit=(event:FormEvent)=>{event.preventDefault();void ledger(true);};
  return (
    <Panel id="brandforgeos-analytics" title="Campaign analytics" description="Track the performance results your team records for each campaign and channel.">
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))',
          gap: space.md,
          marginBottom: space.lg,
        }}
      >
        {[
          ['Impressions', performance.impressions ?? 0],
          ['Clicks', performance.clicks ?? 0],
          ['Conversions', performance.conversions ?? 0],
          ['Spend', `$${(Number(performance.spend_cents ?? 0) / 100).toFixed(2)}`],
          ['Revenue', `$${(Number(performance.revenue_cents ?? 0) / 100).toFixed(2)}`],
        ].map(([label, value]) => (
          <div key={String(label)} style={cardStyle}>
            <div style={{ color: semantic.textMuted, fontSize: 12 }}>{label}</div>
            <strong style={{ fontSize: 24 }}>{String(value)}</strong>
          </div>
        ))}
      </div>
      <CreateGrid onSubmit={submit} canWrite={canWrite}>
        <Select label="Campaign" value={campaignId} onChange={id=>{if(!held&&!busy){setCampaignId(id);setMetrics([]);setConfirmed(false);}}} required options={campaigns.map((item) => [item.id, item.name])} />
        <Field label="Observation date (UTC)" value={metricDate} onChange={v=>{if(!held)setMetricDate(v);}} type="date" required />
        <Field label="Channel" value={channel} onChange={v=>{if(!held)setChannel(v);}} required />
        <Field label="Impressions" value={impressions} onChange={setImpressions} type="number" />
        <Field label="Clicks" value={clicks} onChange={setClicks} type="number" />
        <Field label="Conversions" value={conversions} onChange={setConversions} type="number" />
        <Field label="Actual spend ($)" value={spend} onChange={v=>{if(!held)setSpend(v);}} type="number" min="0" step="0.01" />
        <Field label="Attributed revenue ($)" value={revenue} onChange={v=>{if(!held)setRevenue(v);}} type="number" min="0" step="0.01" />
        <label><input type="checkbox" checked={confirmed} disabled={busy||held} onChange={e=>setConfirmed(e.target.checked)}/> I verified these are actual observations, not estimates or a cumulative total previously recorded.</label>
        <button type="submit" style={subtleButton} disabled={saving||busy||!canWrite||(!confirmed&&!held)}>{held?'Recover exact original metric':'Record actual metrics'}</button>
      </CreateGrid>
      {notice&&<p role="status">{notice}</p>}
      <button type="button" style={subtleButton} disabled={busy||!campaignId} onClick={()=>void ledger()}>View selected campaign observation ledger</button>
      {metrics.length>0&&<div style={{display:'grid',gap:8,marginBlock:12}}>{metrics.map(r=><article key={r.id} style={cardStyle}><strong>{String(r.metricDate).slice(0,10)} · {r.channel||'Unspecified channel'}</strong><p>{r.impressions} impressions · {r.clicks} clicks · {r.conversions} conversions</p><p>Spend ${(r.spendCents/100).toFixed(2)} · Revenue ${(r.revenueCents/100).toFixed(2)} · {r.spendCents>0?'ROAS '+(r.revenueCents/r.spendCents).toFixed(2)+'×':'ROAS unavailable'}</p><small>Recorded observation {r.id}</small></article>)}</div>}
      <a
        href="/api/modules/brandforgeos/export?format=csv"
        style={{
          ...subtleButton,
          display: 'inline-flex',
          gap: 7,
          alignItems: 'center',
          textDecoration: 'none',
        }}
      >
        <Download size={15} /> Download real CSV export
      </a>
    </Panel>
  );
}

function GenerationPanel({ generations, brands, campaigns, provider, contract, saving, mutate, canWrite }: { generations: BrandForgeGeneration[]; brands: BrandForgeBrand[]; campaigns: BrandForgeCampaign[]; provider: { name: string; configured: boolean }; contract: any; saving: boolean; mutate: (task: () => Promise<unknown>) => Promise<void>; canWrite: boolean }) {
  const [type, setType] = useState('copy');
  const [prompt, setPrompt] = useState('');
  const [brandId, setBrandId] = useState('');
  const [campaignId, setCampaignId] = useState('');
  const [copyType, setCopyType] = useState('email');
  const [tone, setTone] = useState('Professional');
  const [audience, setAudience] = useState('');
  const [objective, setObjective] = useState('conversion');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void mutate(async () => {
      await moduleShellApi.brandforgeos.generate({
        type,
        prompt,
        brandId: brandId || null,
        campaignId: campaignId || null,
        copyType: type === 'copy' ? copyType : null,
        channel: type === 'copy' ? copyType : null,
        tone: type === 'copy' ? tone : null,
        audience: audience || null,
        objective: objective || null,
        idempotencyKey: uniqueKey('brandforge-ui'),
      });
      setPrompt('');
    });
  };
  return (
    <Panel id="brandforgeos-ai" title="AI workflows" description="Turn an approved brand and campaign brief into review-ready copy and creative directions.">
      <div
        style={{
          ...cardStyle,
          marginBottom: space.lg,
          borderColor: provider.name === 'disabled' ? semantic.accentDanger : '#a855f7',
        }}
      >
        AI-assisted creation: <strong>{provider.name === 'disabled' ? 'Setup needed' : 'Ready'}</strong>
        {provider.name === 'disabled' && <span style={{ color: semantic.accentDanger }}> — ask an administrator to enable AI-assisted creation.</span>}
      </div>
      <CreateGrid onSubmit={submit} canWrite={canWrite}>
        <Select
          label="Workflow"
          value={type}
          onChange={setType}
          required
          options={[
            ['copy', 'Copy variants'],
            ['strategy', 'Campaign strategy'],
            ['campaign_ideas', 'Campaign ideas'],
          ]}
        />
        {type === 'copy' && <Select label="Channel / copy type" value={copyType} onChange={setCopyType} required options={(contract?.copyModes || []).map((value: string) => [value, value.replaceAll('_', ' ')])} />}
        {type === 'copy' && <Select label="Tone" value={tone} onChange={setTone} required options={(contract?.tones || []).map((value: string) => [value, value])} />}
        <Field label="Audience" value={audience} onChange={setAudience} />
        <Field label="Objective" value={objective} onChange={setObjective} />
        <Field label="Brief" value={prompt} onChange={setPrompt} required multiline />
        <Select label="Brand kit" value={brandId} onChange={setBrandId} options={brands.map((item) => [item.id, item.name])} />
        <Select label="Campaign" value={campaignId} onChange={setCampaignId} options={campaigns.map((item) => [item.id, item.name])} />
        <Submit saving={saving} disabled={provider.name === 'disabled'} label="Generate material" />
      </CreateGrid>
      <div style={{ display: 'grid', gap: space.md }}>
        {generations.length ? (
          generations.map((generation) => (
            <article key={generation.id} style={cardStyle}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <strong>{generation.generationType.replaceAll('_', ' ')}</strong>
                <span style={{ color: '#86efac', fontSize: 12 }}>AI-assisted · Saved · Ready to review</span>
              </div>
              <GenerationResult output={generation.output} />
              <details style={{ color: semantic.textMuted, fontSize: 12, marginTop: 10 }}>
                <summary style={{ cursor: 'pointer' }}>Technical details</summary>
                <p>{generation.provider} · {generation.model} · {generation.tokenCount} usage units</p>
              </details>
            </article>
          ))
        ) : (
          <Empty text="No generation results yet." />
        )}
      </div>
    </Panel>
  );
}

function GenerationResult({ output }: { output: Record<string, unknown> }) {
  const variants = Array.isArray(output.variants) ? output.variants as Array<Record<string, unknown>> : [];
  const ideas = Array.isArray(output.ideas) ? output.ideas as Array<Record<string, unknown>> : [];
  const suggestions = Array.isArray(output.suggestions) ? output.suggestions : [];
  if (variants.length) {
    return <div style={{ display: 'grid', gap: 10, marginTop: 12 }}>{variants.map((variant, index) => (
      <section key={`${String(variant.title)}-${index}`} style={{ borderTop: `1px solid ${semantic.border}`, paddingTop: 10 }}>
        <strong>{String(variant.title || `Copy option ${index + 1}`)}</strong>
        <p style={{ color: semantic.textMuted, whiteSpace: 'pre-wrap', lineHeight: 1.55 }}>{String(variant.content || '')}</p>
      </section>
    ))}</div>;
  }
  if (ideas.length) {
    return <div style={{ display: 'grid', gap: 10, marginTop: 12 }}>{ideas.map((idea, index) => (
      <section key={`${String(idea.name)}-${index}`} style={{ borderTop: `1px solid ${semantic.border}`, paddingTop: 10 }}>
        <strong>{String(idea.name || `Campaign idea ${index + 1}`)}</strong>
        <p style={{ color: '#f0abfc', marginBottom: 4 }}>{String(idea.objective || '')}</p>
        <p style={{ color: semantic.textMuted, lineHeight: 1.55 }}>{String(idea.description || '')}</p>
        {Array.isArray(idea.channels) && <div style={{ color: semantic.textMuted, fontSize: 12 }}>Best channels: {idea.channels.map(String).join(', ')}</div>}
      </section>
    ))}</div>;
  }
  if (typeof output.title === 'string' || typeof output.content === 'string') {
    return <section style={{ borderTop: `1px solid ${semantic.border}`, paddingTop: 10, marginTop: 12 }}>
      {typeof output.title === 'string' && <strong>{output.title}</strong>}
      {typeof output.content === 'string' && <p style={{ color: semantic.textMuted, whiteSpace: 'pre-wrap', lineHeight: 1.55 }}>{output.content}</p>}
      {suggestions.length > 0 && <ul style={{ color: semantic.textMuted }}>{suggestions.map((item, index) => <li key={`${String(item)}-${index}`}>{String(item)}</li>)}</ul>}
    </section>;
  }
  return <p style={{ color: semantic.textMuted }}>This saved result has no displayable copy yet.</p>;
}

function SettingsPanel({ workspace, saving, mutate, canWrite }: { workspace: any; saving: boolean; mutate: (task: () => Promise<unknown>) => Promise<void>; canWrite: boolean }) {
  const [industry, setIndustry] = useState(workspace.profile?.industry || '');
  const [products, setProducts] = useState(workspace.profile?.products || '');
  const [customer, setCustomer] = useState(workspace.profile?.idealCustomer || '');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void mutate(() =>
      moduleShellApi.brandforgeos.saveWorkspace({
        expectedVersion: workspace.version,
        completed: true,
        industry: industry || null,
        businessType: workspace.profile?.businessType || null,
        products: products || null,
        idealCustomer: customer || null,
        geographicMarket: workspace.profile?.geographicMarket || null,
        competitors: workspace.profile?.competitors || null,
        goals: workspace.profile?.goals || [],
        channels: workspace.profile?.channels || [],
      }),
    );
  };
  return (
    <Panel id="brandforgeos-settings" title="Workspace profile" description="These settings guide BrandForgeOS only. Organization name, team members, plans, and billing stay in OperatorOS.">
      <CreateGrid onSubmit={submit} canWrite={canWrite}>
        <Field label="Industry" value={industry} onChange={setIndustry} />
        <Field label="Products and services" value={products} onChange={setProducts} multiline />
        <Field label="Ideal customer" value={customer} onChange={setCustomer} multiline />
        <Submit saving={saving} label="Save workspace profile" />
      </CreateGrid>
      <div style={{ ...cardStyle, color: semantic.textMuted }}>Team access, profile, billing, and support are available from the shared account menu above.</div>
    </Panel>
  );
}

function CreateGrid({ onSubmit, children, canWrite = true }: { onSubmit: (event: FormEvent) => void; children: React.ReactNode; canWrite?: boolean }) {
  return (
    <form
      onSubmit={canWrite ? onSubmit : (event) => event.preventDefault()}
      aria-disabled={!canWrite}
      style={{
        ...cardStyle,
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit,minmax(190px,1fr))',
        gap: space.md,
        alignItems: 'end',
        marginBottom: space.lg,
      }}
    >
      <fieldset disabled={!canWrite} style={{ border: 0, padding: 0, margin: 0, display: 'contents' }}>
        {children}
      </fieldset>
    </form>
  );
}
function CardGrid({ children }: { children: React.ReactNode }) {
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit,minmax(260px,1fr))',
        gap: space.md,
      }}
    >
      {children}
    </div>
  );
}
function Field({ label, value, onChange, required, multiline, type = 'text', min, step }: { label: string; value: string; onChange: (value: string) => void; required?: boolean; multiline?: boolean; type?: string; min?: string; step?: string }) {
  return (
    <label style={{ color: semantic.textMuted, fontSize: 12 }}>
      {label}
      {multiline ? <textarea aria-label={label} required={required} value={value} onChange={(event) => onChange(event.target.value)} rows={3} style={{ ...inputStyle, marginTop: 5, resize: 'vertical' }} /> : <input aria-label={label} type={type} min={min} step={step} required={required} value={value} onChange={(event) => onChange(event.target.value)} style={{ ...inputStyle, marginTop: 5 }} />}
    </label>
  );
}
function Select({ label, value, onChange, options, required }: { label: string; value: string; onChange: (value: string) => void; options: string[][]; required?: boolean }) {
  return (
    <label style={{ color: semantic.textMuted, fontSize: 12 }}>
      {label}
      <select aria-label={label} required={required} value={value} onChange={(event) => onChange(event.target.value)} style={{ ...inputStyle, marginTop: 5 }}>
        <option value="">None selected</option>
        {options.map(([id, name]) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
}
function Submit({ saving, label, disabled = false }: { saving: boolean; label: string; disabled?: boolean }) {
  return (
    <button
      type="submit"
      disabled={saving || disabled}
      style={{
        ...buttonStyle,
        opacity: saving || disabled ? 0.55 : 1,
        display: 'inline-flex',
        justifyContent: 'center',
        alignItems: 'center',
        gap: 7,
      }}
    >
      <Plus size={15} /> {saving ? 'Saving…' : label}
    </button>
  );
}
function Empty({ text }: { text: string }) {
  return <div style={{ ...cardStyle, color: semantic.textMuted, fontSize: fontSize.sm }}>{text}</div>;
}
