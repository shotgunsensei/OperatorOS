'use client';

import { useEffect, useState } from 'react';
import { Monitor, ShieldCheck, FileCheck2, LockKeyhole, ClipboardList } from 'lucide-react';
import { TOOL_MODULE_CATALOG, type ToolModuleCatalogResponse } from '@operatoros/sdk';
import { useAuth } from './AuthProvider';
import { useTenant, type TenantSummary } from './TenantProvider';
import { toolModulesApi } from '@/lib/auth';
import { colors } from '@/lib/design-tokens';
import OfficeExitDeliveryDesk from './OfficeExitDeliveryDesk';
import AppLogo from './AppLogo';
import CatalogAppArtwork from './CatalogAppArtwork';

// Tool product slugs remain unchanged; map only their visual identity.
const toolArt = { officeexit: 'officeexit', vendortrust365: 'vendortrust' } as const;

const descriptions = {
  officeexit: 'All ten current OfficeExit 2026 features, including Publisher Rescue, for your entire tenant. No per-user, device or site limits.',
  vendortrust365: 'Review Microsoft 365 application permissions and prepare evidence reports on Windows.',
};

const pendingLabels:Record<string,string>={
 refund_rules:'Refund policy',edition_release_compatibility:'Edition and release compatibility',
 upgrade_eligibility:'Upgrade eligibility',device_and_offline_behavior:'Device and offline behavior',
 accepted_private_distribution:'Accepted private distribution',
};
/** This is deliberately a desktop tool catalog entry, not a hosted assessment
 * workspace. The current server readiness contract can never prove purchase,
 * artifact integrity, application access, Microsoft consent, or an audit. */
function VendorTrustCatalogGuide({data}:{data:ToolModuleCatalogResponse|null|undefined}){
 const tools=data?.tools,decisions=data?.pendingDecisions;
 const entries=Array.isArray(tools)?tools.filter(row=>row?.slug==='vendortrust365'):[];
 const release=entries.length===1?entries[0]:null;
 const exact=!!data&&data.checkoutAvailable===false&&release?.runtime==='windows_local'&&release.purchaseKind==='one_time'&&
  release.price?.amountMinor===9900&&release.price.currency==='usd'&&release.coverage==='entire_tenant'&&
  release.salesEnabled===false&&release.downloadsAvailable===false&&release.releaseStatus==='not_accepted'&&release.editionCompatibility==='pending_acceptance';
 const pending=exact&&Array.isArray(decisions)?decisions.filter(key=>Object.hasOwn(pendingLabels,key)):[];
 const tile={border:'1px solid #8093c0',borderRadius:9,padding:10,minWidth:0,overflowWrap:'anywhere' as const,background:colors.bgSecondary};
 return <section aria-label="VendorTrust365 assessment scope and release status" style={{display:'grid',gap:10,marginTop:14,minWidth:0}}>
  <div style={{padding:12,borderRadius:10,minWidth:0,overflowWrap:'anywhere',color:'#f4f7ff',backgroundImage:'linear-gradient(90deg,rgba(19,28,57,.97),rgba(37,49,87,.81) 60%,rgba(22,34,56,.57)),url(/app-brand/vendortrust-hero.webp)',backgroundSize:'cover',backgroundPosition:'center'}}>
   <small style={{fontWeight:800,letterSpacing:'.09em',color:'#d6e4ff'}}>VENDORTRUST365 / WINDOWS SECURITY EVIDENCE</small>
   <h4 style={{margin:'7px 0',fontSize:18}}>Review application access before trusting it.</h4>
   <p style={{margin:0,lineHeight:1.5,fontSize:13}}>Independent Microsoft 365 permission-review and evidence-reporting tool for Windows. This listing does not contain your directory data or run an assessment.</p>
  </div>
  <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,128px),1fr))',gap:8}}>
   <div style={tile}><Monitor aria-hidden="true" size={19} color="#a6bcff"/><strong style={{display:'block',marginTop:5}}>Windows local</strong><small style={{color:colors.textDim}}>Not a hosted monitoring console</small></div>
   <div style={tile}><FileCheck2 aria-hidden="true" size={19} color="#89d1c3"/><strong style={{display:'block',marginTop:5}}>Evidence reports</strong><small style={{color:colors.textDim}}>Permission-review scope only</small></div>
  </div>
  <div style={{...tile,borderColor:'#a6bcff'}}><strong><LockKeyhole aria-hidden="true" size={16}/> Release availability</strong>
   <p style={{margin:'7px 0',fontSize:13,color:colors.textDim}}>{exact?'Current catalog confirms: release acceptance pending. Sales and downloads remain closed.':'Current organization release readiness has not been verified. No purchase or download is available from this listing.'}</p>
   {exact&&pending.length>0&&<details><summary style={{cursor:'pointer',fontWeight:700}}>Remaining catalog release decisions</summary>
     <ul style={{paddingInlineStart:20,fontSize:13,color:colors.textDim}}>{pending.map(key=><li key={key}>{pendingLabels[key]}</li>)}</ul></details>}
  </div>
  <details style={{...tile}}><summary style={{cursor:'pointer',fontWeight:750}}>Review authorized assessment scope</summary>
   <ol style={{paddingInlineStart:20,fontSize:13,lineHeight:1.55,color:colors.textDim}}>
    <li>Use a separately accepted Windows release when available. This page does not provide or install executable files.</li>
    <li><ShieldCheck aria-hidden="true" size={15}/> Confirm authority for the exact audited Microsoft 365 directory. OperatorOS organization membership and payment do not grant Microsoft Graph consent or audit access.</li>
    <li><ClipboardList aria-hidden="true" size={15}/> Review application-permission evidence in the local utility and prepare your own evidence report. No current assessment, vendor finding, risk score or due review is recorded here.</li>
   </ol>
  </details>
 </section>;
}

export default function IndependentToolsCatalog() {
  const { user, loading: authLoading, captureIdentity } = useAuth();
  const { activeTenant, loading: tenantLoading } = useTenant();
  const tenantId = activeTenant?.id ?? null;
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    userId: string; tenant: TenantSummary; attempt: number; identityCurrent: () => boolean;
    data: ToolModuleCatalogResponse | null;
  } | null>(null);

  useEffect(() => {
    if (!user || !activeTenant || !tenantId || authLoading || tenantLoading) return;
    const controller = new AbortController();
    const identityCurrent = captureIdentity(user);
    const current = () => !controller.signal.aborted && identityCurrent();
    void toolModulesApi.catalog(tenantId, controller.signal).then(data => {
      if (data.contractVersion !== 1 || data.tenantId !== tenantId) throw new Error('Catalog context mismatch');
      if (current()) setResult({ userId: user.id, tenant: activeTenant, attempt, identityCurrent, data });
    }).catch(() => {
      if (current()) setResult({ userId: user.id, tenant: activeTenant, attempt, identityCurrent, data: null });
    });
    return () => controller.abort();
  }, [user, activeTenant, tenantId, authLoading, tenantLoading, captureIdentity, attempt]);

  // Clear presentation synchronously on identity/tenant changes, before effects
  // run. Aborting alone cannot stop an already fulfilled stale response.
  const visible = !authLoading && !tenantLoading && user && tenantId
    && result?.userId === user.id && result.tenant === activeTenant && result.attempt === attempt
    && result.identityCurrent()
    ? result : null;
  const message = authLoading || tenantLoading
    ? 'Checking your organization.'
    : !user || !tenantId
      ? 'Choose an organization to check purchase eligibility.'
      : !visible
        ? 'Checking purchase eligibility.'
        : !visible.data
          ? 'Purchase eligibility could not be checked. No purchase or access changed.'
          : visible.data.purchaseEligibility.eligible
            ? 'Your organization owner can purchase either tool once sales open. A paid base plan is not required.'
            : 'Only the current organization owner can make this purchase. A paid base plan is not required.';

  return (
    <section aria-labelledby="independent-tools-heading" data-testid="independent-tools-catalog" style={{ margin: '0 0 28px' }}>
      <h2 id="independent-tools-heading" style={{ fontSize: 20, margin: '0 0 8px', color: colors.text }}>One-time tools</h2>
      <p style={{ margin: '0 0 16px', color: colors.textDim, fontSize: 14, lineHeight: 1.6 }}>
        Separate tenant add-ons for free and paid accounts. Each tool is purchased independently,
        with no subscription renewal or bundled annual updates or support fee.
      </p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 260px), 1fr))', gap: 16 }}>
        {TOOL_MODULE_CATALOG.map(tool => (
          <article key={tool.slug} data-testid={`independent-tool-${tool.slug}`} style={{ padding: 20, minWidth: 0, boxSizing: 'border-box', border: `1px solid ${colors.border}`, borderRadius: 12, background: colors.bgSecondary }}>
            <CatalogAppArtwork slug={toolArt[tool.slug]} />
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, margin: '12px 0 10px' }}>
              <AppLogo name={tool.name} slug={toolArt[tool.slug]} size={36} />
              <h3 style={{ margin: 0, fontSize: 17, color: colors.text, minWidth: 0, overflowWrap: 'anywhere' }}>{tool.name}</h3>
            </div>
            <p style={{ margin: '0 0 12px', fontSize: 14, lineHeight: 1.6, color: colors.textDim }}>{descriptions[tool.slug]}</p>
            <p style={{ margin: '0 0 10px', color: colors.text, fontSize: 15 }}>$99 USD once for your entire tenant.</p>
            <p style={{ margin: 0, color: colors.textMuted, fontSize: 13 }}>Purchase and download are not open yet. Future major-version coverage has not been decided.</p>
            {tool.slug==='vendortrust365'&&<VendorTrustCatalogGuide data={visible?.data}/>}
            {tool.slug==='officeexit'&&visible?.data?.purchaseEligibility.eligible&&tenantId&&<OfficeExitDeliveryDesk key={tenantId+':'+user?.id} tenantId={tenantId}/>}
          </article>
        ))}
      </div>
      <p role="status" aria-live="polite" data-testid="independent-tool-eligibility" style={{ margin: '14px 0 0', fontSize: 13, color: colors.textDim }}>{message}</p>
      {visible && !visible.data && (
        <button type="button" onClick={() => setAttempt(value => value + 1)} style={{ minHeight: 44, marginTop: 10, padding: '8px 14px', border: `1px solid ${colors.border}`, borderRadius: 8, background: colors.bgHover, color: colors.text, cursor: 'pointer' }}>Check again</button>
      )}
    </section>
  );
}
