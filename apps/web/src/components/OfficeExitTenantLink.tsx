'use client';

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Building2, ShieldCheck, ArrowRight } from 'lucide-react';
import { isToolBridgeUuid } from '@operatoros/sdk';
import { useAuth } from './AuthProvider';
import { useTenant, type TenantSummary } from './TenantProvider';
import { toolModulesApi } from '@/lib/auth';
import { colors } from '@/lib/design-tokens';

const panel:CSSProperties={display:'grid',gap:12,minWidth:0,padding:'clamp(12px,3vw,22px)',border:'1px solid #456e7b',borderRadius:12,background:'#132530',color:'#f1f5f9',overflowWrap:'anywhere'};
const action:CSSProperties={minHeight:44,padding:'10px 16px',border:'1px solid #8cc9dd',borderRadius:8,background:'#164b60',color:'#f1f5f9',fontWeight:750,whiteSpace:'normal'};
const tiny:CSSProperties={fontSize:11,letterSpacing:'.12em',fontWeight:800,color:'#a5e2f3',textTransform:'uppercase'};
type Review = Awaited<ReturnType<typeof toolModulesApi.resolveOfficeexitLink>>;
export default function OfficeExitTenantLink() {
  const { user, loading: authLoading, captureIdentity } = useAuth();
  const { activeTenant, loading: tenantLoading } = useTenant();
  const latestTenant = useRef(activeTenant);
  latestTenant.current = activeTenant;
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    tenant: TenantSummary; identityCurrent: () => boolean; attempt: number; requestId: string;
    origin?: string; review?: Review; error?: string;
  } | null>(null);
  const [approved, setApproved] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  useEffect(() => {
    setApproved(false); setSending(false); setSendError('');
    if (!user || !activeTenant || authLoading || tenantLoading) return;
    const controller = new AbortController(), identityCurrent = captureIdentity(user);
    const current = () => !controller.signal.aborted && identityCurrent() && latestTenant.current === activeTenant;
    const requestId = new URLSearchParams(window.location.search).get('request') ?? '';
    const state = { tenant: activeTenant, identityCurrent: current, attempt, requestId };
    void (async () => {
      try {
        if (!isToolBridgeUuid(requestId)) throw new Error('Start this connection from your OfficeExit organization.');
        const configuration = await toolModulesApi.officeexitLinkConfiguration(activeTenant.id, controller.signal);
        if (!current()) return;
        if (configuration.tenantId !== activeTenant.id || !configuration.enabled || !configuration.officeexitOrigin) {
          throw new Error('OfficeExit account linking is not open yet. No connection changed.');
        }
        const origin = new URL(configuration.officeexitOrigin);
        if (origin.protocol !== 'https:' || origin.origin !== configuration.officeexitOrigin) throw new Error('Link configuration is unavailable.');
        const review = await toolModulesApi.resolveOfficeexitLink(activeTenant.id, requestId, controller.signal);
        if (review.tenantId !== activeTenant.id || review.requestId !== requestId) throw new Error('The organization context changed. Start again.');
        if (current()) setResult({ ...state, origin: origin.origin, review });
      } catch (error) {
        if (current()) setResult({ ...state, error: error instanceof Error ? error.message : 'This connection could not be reviewed. Start again in OfficeExit.' });
      }
    })();
    return () => controller.abort();
  }, [user, activeTenant, authLoading, tenantLoading, captureIdentity, attempt]);
  const visible = !authLoading && !tenantLoading && result?.tenant === activeTenant && result.attempt === attempt
    && result.identityCurrent() ? result : null;
  const review = visible?.review;
  async function confirm() {
    if (!visible || !review || !approved || sending || !visible.origin || !visible.identityCurrent()) return;
    setSending(true); setSendError('');
    try {
      const response = await toolModulesApi.approveOfficeexitLink(visible.tenant.id, visible.requestId);
      if (!visible.identityCurrent()) return;
      const url = new URL(response.redirectUrl);
      if (url.origin !== visible.origin || url.pathname !== '/operatoros/link' || url.searchParams.size !== 1
        || url.searchParams.get('request') !== visible.requestId || url.hash || url.username || url.password) {
        throw new Error('The return destination could not be verified.');
      }
      window.location.assign(url.href);
    } catch {
      if (visible.identityCurrent()) { setSendError('Approval could not be confirmed. Start again in OfficeExit; no completed connection is being assumed.'); setSending(false); }
    }
  }
  return <main style={{ maxWidth: 850, margin: 'clamp(12px,4vw,48px) auto', padding:'clamp(12px,3vw,24px)', color:colors.text,display:'grid',gap:16,minWidth:0,boxSizing:'border-box' }}>
    <header style={{...panel,padding:'clamp(16px,4vw,32px)',background:'linear-gradient(100deg,#101c24fa,#152b36dc 60%,#16323c99),url(/app-brand/officeexit-hero.webp) center/cover #132530'}}>
      <div style={{display:'flex',alignItems:'center',gap:10,minWidth:0}}><img src="/app-brand/officeexit-mark.svg" width={44} height={44} alt="" style={{flexShrink:0}}/><span style={tiny}>OfficeExit 2026 / Organization onboarding</span></div>
      <h1 style={{fontSize:'clamp(23px,4vw,36px)',margin:0,lineHeight:1.2}}>Connect your OfficeExit organization</h1>
      <p style={{lineHeight:1.6,margin:0,color:'#d1e6ed'}}>Review both organizations before linking this tenant purchase. Linking does not make a purchase or change your subscription.</p>
    </header>
    <section style={panel} aria-label="Organization connection review">
      <div style={{display:'flex',alignItems:'center',gap:8}}><ShieldCheck size={20} aria-hidden="true"/><span style={tiny}>01 / Confirm the current request</span></div>
      {!user ? <p>Sign in to OperatorOS, then reopen this request from OfficeExit.</p> : !activeTenant ? <p>Select your organization in OperatorOS, then start again from OfficeExit.</p>
      : !visible ? <p role="status">Checking the connection request.</p>
        : visible.error ? <><p role="alert">{visible.error}</p><button type="button" onClick={() => setAttempt(value => value + 1)} style={action}>Check again</button></>
          : review ? <>
            <dl style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,220px),1fr))',gap:10,margin:0,lineHeight:1.5}}>
              <div style={{...panel,padding:12,borderInlineStart:'4px solid #8cc9dd'}}><dt style={{...tiny,display:'flex',gap:7,alignItems:'center'}}><Building2 size={20} aria-hidden="true"/> OperatorOS tenant</dt><dd style={{margin:0,fontSize:18,fontWeight:750}}>{review.tenantName}<small style={{display:'block',fontSize:12,fontWeight:500,marginTop:5}}>{review.tenantId}</small></dd></div>
              <div style={{...panel,padding:12,borderInlineStart:'4px solid #8cc9dd'}}><dt style={{...tiny,display:'flex',gap:7,alignItems:'center'}}><Building2 size={20} aria-hidden="true"/> OfficeExit organization</dt><dd style={{margin:0,fontSize:18,fontWeight:750}}>{review.officeexitOrganizationName}<small style={{display:'block',fontSize:12,fontWeight:500,marginTop:5}}>{review.officeexitOrganizationId}</small></dd></div>
              <div style={{...panel,padding:12,gridColumn:'1/-1'}}><dt style={tiny}>OfficeExit account</dt><dd style={{margin:0}}>{review.officeexitUserId}</dd></div>
            </dl>
            <div style={{...panel,padding:12}}><span style={tiny}>02 / Approve only the exact connection</span><label style={{display:'flex',gap:12,alignItems:'center',minHeight:48}}>
              <input type="checkbox" checked={approved} disabled={sending} onChange={event => setApproved(event.target.checked)} />
              I own these organizations and approve this connection.
            </label></div>
            <div style={{...panel,padding:12}}><span style={tiny}>03 / Complete confirmation in OfficeExit</span><p style={{lineHeight:1.6,margin:0}}>Continue to OfficeExit to confirm there within one minute. Both confirmations are required.</p><button type="button" disabled={!approved || sending} onClick={() => void confirm()} style={action}>{sending ? 'Preparing confirmation…' : 'Approve and continue to OfficeExit'} <ArrowRight size={16} aria-hidden="true"/></button></div>
            {sendError && <p role="alert">{sendError}</p>}
          </> : null}
    </section>
  </main>;
}
