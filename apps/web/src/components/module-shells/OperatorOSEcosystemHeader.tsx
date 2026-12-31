'use client';

import React, { useId, useState } from 'react';
import { CreditCard, Grid2X2, LifeBuoy, UserRound } from 'lucide-react';
import OperatorOSAccountMenu from '@/components/OperatorOSAccountMenu';
import TrialConversionNotice, { useActiveTrial } from '@/components/TrialConversionNotice';
import { useAuth } from '@/components/AuthProvider';
import OperatorLogo from '@/components/brand/OperatorLogo';
import AppLogo from '@/components/AppLogo';
import { getAppIdentity } from '@/lib/app-logos';
import TenantMessenger from '@/components/TenantMessenger';
import SharedCustomerPicker from './SharedCustomerPicker';
import { useTenant } from '@/components/TenantProvider';
import { buildOperatorOSHelpUrl, DEFAULT_OPERATOROS_NAVIGATION_URLS } from '../../../../../packages/modules/navigation.js';
import { PLATFORM_DOMAINS } from '../../../../../packages/sdk/src/ecosystem.js';

export default function OperatorOSEcosystemHeader({
  moduleName,
  moduleSlug,
  compactWorkspaceContext = false,
  hideMessenger = false,
}: {
  moduleName: string;
  moduleSlug: string;
  compactWorkspaceContext?: boolean;
  hideMessenger?: boolean;
}) {
  const { user, logoutEverywhere } = useAuth();
  const { activeTenant } = useTenant();
  const trial = useActiveTrial();
  const organization = activeTenant?.name ?? 'None selected';
  const signedInAs = user?.name || user?.email || 'Unknown user';
  const identity = getAppIdentity(moduleSlug);
  const stableMobileContext = moduleSlug === 'pulsedesk' || moduleSlug === 'snapproofos';
  const chromeStyle = identity ? {
    '--module-accent': identity.accent, '--module-secondary': identity.secondary,
    '--module-ground': identity.canvas, '--module-font': identity.displayFont,
    '--module-art': 'url("' + identity.artwork + '")',
  } as React.CSSProperties : undefined;
  const [loggingOut, setLoggingOut] = useState(false);
  const [customerScopeOpen, setCustomerScopeOpen] = useState<string | null>(null);
  const customerScope = JSON.stringify([activeTenant?.id, moduleSlug]);
  const customersOpen = customerScopeOpen === customerScope;
  const customerPanel = useId();
  const [logoutError, setLogoutError] = useState<string | null>(null);

  async function globalLogout() {
    setLoggingOut(true);
    setLogoutError(null);
    try {
      await logoutEverywhere();
      window.location.assign(`${PLATFORM_DOMAINS.root}/signed-out?signed_out=global`);
    } catch {
      setLogoutError('We could not sign you out everywhere. This session is still active. Try again in a moment.');
      setLoggingOut(false);
    }
  }

  const links = [
    { label: 'My Apps', href: DEFAULT_OPERATOROS_NAVIGATION_URLS.appsUrl, Icon: Grid2X2 },
    { label: 'Profile and security', href: DEFAULT_OPERATOROS_NAVIGATION_URLS.profileUrl, Icon: UserRound },
    { label: 'Billing and plans', href: DEFAULT_OPERATOROS_NAVIGATION_URLS.billingUrl, Icon: CreditCard },
    { label: 'Help and support', href: buildOperatorOSHelpUrl({ module: moduleSlug }), Icon: LifeBuoy },
  ];

  return (
    <>
      <style>{`
        .operatoros-ecosystem-header { background:#121820; color:#f1f5f9; border-bottom:1px solid #2b3746; padding:10px 18px; position:relative; z-index:20; }
        .operatoros-ecosystem-header__row { max-width:1320px; margin:0 auto; display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap; }
        .operatoros-ecosystem-header[data-brand-motif] { border-top:2px solid var(--module-accent); border-bottom-color:color-mix(in srgb,var(--module-accent) 27%,#2b3746); background:linear-gradient(110deg,color-mix(in srgb,var(--module-ground) 88%,#08111c),#121c2b 72%); box-shadow:inset 0 1px 0 #d6f2ff19,0 4px 15px #050c174d; }
        .operatoros-ecosystem-header__product { display:inline-flex;align-items:center;gap:8px;min-width:0; }
        .operatoros-ecosystem-header__product strong { color:var(--module-accent,#f1f5f9);font-family:var(--module-font,inherit);font-size:1rem;letter-spacing:-.025em; }
        .operatoros-ecosystem-header__spot { display:none; }
        @media(min-width:1100px){ .operatoros-ecosystem-header__spot { display:block;width:68px;height:28px;flex:none;background:var(--module-art) center/cover no-repeat;border-radius:3px; } }
        .operatoros-ecosystem-header__identity { min-width:0; display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
        .operatoros-ecosystem-header__brand { display:inline-flex; color:#f1f5f9; text-decoration:none; }
        .operatoros-ecosystem-header__context { color:#aeb9c7; font-size:12px; overflow-wrap:anywhere; }
        .operatoros-ecosystem-header__compact-context { display:none; }
        .operatoros-ecosystem-header__workspace-tools { display:grid; gap:4px; min-width:0; }
        .operatoros-ecosystem-header__customer-trigger { justify-content:flex-start; width:max-content; max-width:100%; }
        .operatoros-ecosystem-header__customer-panel { grid-column:1/-1; min-width:0; }

        .operatoros-ecosystem-header__messenger-slot { display:contents; }
        .operatoros-ecosystem-header__nav { display:flex; align-items:center; gap:5px; flex-wrap:wrap; }
        .operatoros-ecosystem-header__link { display:inline-flex; align-items:center; gap:5px; min-height:40px; padding:8px 10px; color:#dbe4ee; border:1px solid transparent; border-radius:7px; background:transparent; font:inherit; font-size:12px; font-weight:650; text-decoration:none; cursor:pointer; }
        .operatoros-ecosystem-header__link:hover, .operatoros-ecosystem-header__link:focus-visible { color:#fff; background:linear-gradient(145deg,#2b4057,#172638); border-color:var(--module-accent,#8bb9ff); box-shadow:inset 0 1px 0 #e0f4ff25; }
        .operatoros-ecosystem-header__link:disabled { cursor:wait; opacity:.6; }
        .operatoros-ecosystem-header__error { max-width:1320px; margin:8px auto 0; color:#fca5a5; font-size:12px; }
        .operatoros-ecosystem-header__link { min-height:44px; }
        @media (max-width:760px) { .operatoros-ecosystem-header { padding:10px 12px; } .operatoros-ecosystem-header__nav { width:100%; display:flex; justify-content:flex-end; gap:6px; } .operatoros-ecosystem-header__context { flex-basis:100%; } .operatoros-ecosystem-header__link { justify-content:center; white-space:normal; text-align:center; } }
        @media (max-width:760px) {
          /* Some modules need two context lines once the account has loaded.
             Reserve that space without clipping the context or moving navigation. */
          .operatoros-ecosystem-header[data-reserve-mobile-context] .operatoros-ecosystem-header__context { min-block-size:2lh; }
        }
        @media (max-width:760px) {
          .operatoros-ecosystem-header[data-stable-mobile-context] .operatoros-ecosystem-header__identity { width:100%; }
          .operatoros-ecosystem-header[data-stable-mobile-context] .operatoros-ecosystem-header__context { display:none; }
          .operatoros-ecosystem-header[data-stable-mobile-context] .operatoros-ecosystem-header__compact-context { display:block; flex:0 0 100%; }
          .operatoros-ecosystem-header[data-stable-mobile-context] .operatoros-ecosystem-header__nav {
            display:grid; grid-template-columns:44px minmax(0,1fr) minmax(0,1.3fr) minmax(0,1fr); justify-content:stretch;
          }
          .operatoros-ecosystem-header[data-stable-mobile-context] .operatoros-ecosystem-header__messenger-slot { display:block; min-height:44px; }
          .operatoros-ecosystem-header[data-stable-mobile-context] .operatoros-ecosystem-header__nav > button { min-width:0; padding-inline:6px; }
          .operatoros-ecosystem-header[data-stable-mobile-context] .operatoros-ecosystem-header__nav > a { min-width:0; padding-inline:5px; }
        }
        @media (max-width:640px) {
          .operatoros-ecosystem-header[data-compact-workspace-context] .operatoros-ecosystem-header__context { display:none; }
          .operatoros-ecosystem-header[data-compact-workspace-context] .operatoros-ecosystem-header__identity,
          .operatoros-ecosystem-header[data-compact-workspace-context] .operatoros-ecosystem-header__row { gap:6px; }
          .operatoros-ecosystem-header[data-compact-workspace-context] .operatoros-ecosystem-header__identity { width:100%; }
          .operatoros-ecosystem-header__workspace-tools { flex:0 0 100%; grid-template-columns:minmax(0,1fr) auto; align-items:start; }
          .operatoros-ecosystem-header__customer-trigger { padding-inline:8px; min-width:0; }
          .operatoros-ecosystem-header[data-compact-workspace-context] .operatoros-ecosystem-header__compact-context { display:block; }
        }
        @media (max-width:760px) {
          .operatoros-ecosystem-header__compact-context { min-width:0; color:#aeb9c7; font-size:12px; }
          .operatoros-ecosystem-header__compact-context summary { min-height:44px; display:flex; align-items:center; gap:5px; cursor:pointer; }
          .operatoros-ecosystem-header__compact-context summary::before { content:'▸'; flex:none; }
          .operatoros-ecosystem-header__compact-context[open] summary::before { content:'▾'; }
          .operatoros-ecosystem-header__compact-context summary:focus-visible { outline:2px solid var(--module-accent,#f1f5f9); outline-offset:2px; }
          .operatoros-ecosystem-header__compact-context summary > span { display:block; min-width:0; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
          .operatoros-ecosystem-header__compact-context p { margin:0 0 8px 12px; overflow-wrap:anywhere; }
        }
      `}</style>
      <header className="operatoros-ecosystem-header" style={chromeStyle} data-brand-motif={identity?.motif}
        data-compact-workspace-context={compactWorkspaceContext ? '' : undefined}
        data-reserve-mobile-context={moduleSlug === 'outcall' || moduleSlug === 'faultlinelab' ? '' : undefined}
        data-stable-mobile-context={stableMobileContext ? '' : undefined} data-testid={`${moduleSlug}-ecosystem-header`}>
        <div className="operatoros-ecosystem-header__row">
          <div className="operatoros-ecosystem-header__identity">
            <a className="operatoros-ecosystem-header__brand" href={PLATFORM_DOMAINS.root} aria-label="OperatorOS home">
              <OperatorLogo size={28} wordmarkSize={13} showDomain={false} />
            </a>
            <span aria-hidden="true">/</span>
            <AppLogo name={moduleName} slug={moduleSlug} size={28} />
            <strong>{moduleName}</strong>
            <span className="operatoros-ecosystem-header__context">
              Organization: {organization} · Signed in as {signedInAs}
            </span>
            {stableMobileContext && !compactWorkspaceContext && <details key={activeTenant?.id}
              className="operatoros-ecosystem-header__compact-context">
              <summary><span>Organization: {organization}</span></summary>
              <p>Organization: {organization} · Signed in as {signedInAs}</p>
            </details>}
            {compactWorkspaceContext && <div className="operatoros-ecosystem-header__workspace-tools">
              <details key={activeTenant?.id} className="operatoros-ecosystem-header__compact-context">
                <summary><span>Organization: {organization}</span></summary>
                <p>Organization: {organization} · Signed in as {signedInAs}</p>
              </details>
              <button type="button" className="operatoros-ecosystem-header__link operatoros-ecosystem-header__customer-trigger"
                aria-expanded={customersOpen} aria-controls={customerPanel}
                onClick={() => setCustomerScopeOpen(customersOpen ? null : customerScope)}>Shared customers</button>
              <div id={customerPanel} className="operatoros-ecosystem-header__customer-panel" hidden={!customersOpen}>
                {customersOpen && <SharedCustomerPicker moduleSlug={moduleSlug} />}
              </div>
            </div>}
          </div>
          <nav className="operatoros-ecosystem-header__nav" aria-label="OperatorOS account">
            {!hideMessenger && <div className="operatoros-ecosystem-header__messenger-slot"><TenantMessenger /></div>}
            {links.filter(item => item.label === 'My Apps' || item.label === 'Help and support').map(({ label, href, Icon }) => (
              <a key={label} className="operatoros-ecosystem-header__link" href={href}>
                <Icon size={14} aria-hidden="true" /> {label}
              </a>
            ))}
            <OperatorOSAccountMenu items={[
              ...links.filter(item => item.label !== 'My Apps' && item.label !== 'Help and support').map(({ label, href }) => ({ label: trial && label === 'Billing and plans' ? 'View subscription plans' : label, href })),
              { label: loggingOut ? 'Signing out…' : 'Sign out everywhere', disabled: loggingOut, onSelect: () => void globalLogout(), testId: `${moduleSlug}-global-logout` },
            ]} />
          </nav>
        </div>
        <TrialConversionNotice compact inset testId="module-trial-notice" />
        {!compactWorkspaceContext && <details key={customerScope}
          onToggle={event => setCustomerScopeOpen(event.currentTarget.open ? customerScope : null)} style={{ maxWidth: 1320, margin: '8px auto 0' }}>
          <summary style={{ cursor: 'pointer', padding: '8px 0', fontSize: 13 }}>Shared customers</summary>
          {customersOpen && <SharedCustomerPicker moduleSlug={moduleSlug} />}
        </details>}
        {logoutError && <div className="operatoros-ecosystem-header__error" role="alert">{logoutError}</div>}
      </header>
    </>
  );
}
