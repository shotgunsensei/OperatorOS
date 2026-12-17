'use client';

import React, { useState } from 'react';
import { ClipboardCheck, Rocket } from 'lucide-react';
import { semantic, space } from '@/lib/design-tokens';
import NinjaLaunchKitCompleteWorkspace from './NinjaLaunchKitCompleteWorkspace';
import NinjaLaunchKitShell from './NinjaLaunchKitShell';

type ProductMode = 'kits' | 'execution';

function initialMode(routePath?: string): ProductMode {
  if (!routePath) return 'kits';
  return /^\/(?:launches|plan|artifacts|readiness)(?:\/|$)/.test(routePath) ? 'execution' : 'kits';
}

/**
 * Phase 34's complete launch-kit SaaS and the earlier persisted launch
 * execution/readiness workspace are separate, valid product outcomes. Keep
 * both reachable instead of allowing one restoration phase to retire the
 * other. Deep links select the owning workflow; users can switch explicitly.
 */
export default function NinjaLaunchKitProductShell({
  baseUrl,
  routePath,
  embedded = false,
  view,
  hrefFor = path => path,
  canWrite = true,
  openCampaignView,
}: {
  baseUrl?: string;
  routePath?: string;
  embedded?: boolean;
  view?: string;
  hrefFor?: (path: string) => string;
  canWrite?: boolean;
  openCampaignView?: (next: '/brief' | '/deliverables') => void;
}) {
  const [mode, setMode] = useState<ProductMode>(() =>
    view === 'review' ? 'execution' : initialMode(routePath),
  );
  React.useEffect(
    () => setMode(view === 'review' ? 'execution' : initialMode(routePath)),
    [routePath, view],
  );

  return (
    <div style={{ minHeight: embedded ? 0 : '100vh', background: embedded ? 'transparent' : '#020617', colorScheme: 'dark' }}>
      {!embedded && (
        <nav
          aria-label="Deploy Ops product mode"
          style={{
            position: 'sticky',
            top: 0,
            zIndex: 25,
            display: 'flex',
            gap: 8,
            flexWrap: 'wrap',
            padding: `${space.md}px clamp(16px,4vw,34px)`,
            background: 'rgba(2,6,23,.94)',
            borderBottom: `1px solid ${semantic.border}`,
            backdropFilter: 'blur(12px)',
          }}
        >
          <button
            type="button"
            aria-current={mode === 'kits' ? 'page' : undefined}
            onClick={() => setMode('kits')}
            style={modeButton(mode === 'kits')}
          >
          <Rocket size={15} /> Campaign packages
          </button>
          <button
            type="button"
            aria-current={mode === 'execution' ? 'page' : undefined}
            onClick={() => setMode('execution')}
            style={modeButton(mode === 'execution')}
          >
          <ClipboardCheck size={15} /> Launch workspaces
          </button>
        </nav>
      )}
      {mode === 'kits' ? (
        <NinjaLaunchKitCompleteWorkspace
          baseUrl={baseUrl}
          routePath={routePath}
          embedded={embedded}
          view={view}
          hrefFor={hrefFor}
          openCampaignView={openCampaignView}
          canWrite={canWrite}
        />
      ) : (
        <NinjaLaunchKitShell baseUrl={baseUrl} canWrite={canWrite} />
      )}
    </div>
  );
}

function modeButton(active: boolean): React.CSSProperties {
  return {
    minHeight: 44,
    display: 'inline-flex',
    alignItems: 'center',
    gap: 7,
    padding: '9px 14px',
    borderRadius: 8,
    border: `1px solid ${active ? '#67e8f9' : semantic.border}`,
    background: active ? 'linear-gradient(135deg,rgba(2,132,199,.35),rgba(109,40,217,.3))' : '#07111f',
    color: active ? '#fff' : semantic.textMuted,
    font: 'inherit',
    fontWeight: 800,
    cursor: 'pointer',
  };
}
