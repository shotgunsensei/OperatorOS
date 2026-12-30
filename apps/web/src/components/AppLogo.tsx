'use client';

import React, { useState } from 'react';
import { brand } from '@/lib/brand';
import { getAppIdentity, monogram } from '@/lib/app-logos';

/** Decorative app mark. Keep the visible app name alongside it. */
export default function AppLogo({
  name,
  slug,
  iconKey,
  size = 44,
}: {
  name: string;
  slug: string;
  iconKey?: string | null;
  size?: number;
}) {
  const identity = getAppIdentity(slug) ?? getAppIdentity(iconKey);
  const [failedSources, setFailedSources] = useState<string[]>([]);
  const src = [identity?.compact, identity?.src].find((path): path is string => !!path && !failedSources.includes(path));
  const showLogo = !!src;

  const box: React.CSSProperties = {
    flexShrink: 0,
    width: size,
    height: size,
    borderRadius: Math.round(size * 0.17),
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    fontFamily: brand.fontDisplay,
    fontSize: Math.round(size * 0.36),
    fontWeight: 750,
    color: identity?.accent ?? brand.accentCyan,
    background: showLogo ? 'transparent' : (identity?.canvas ?? brand.bgGlass),
    border: showLogo ? '1px solid transparent' : '1px solid ' + (identity?.stroke ?? brand.borderSoft),
    boxSizing: 'border-box',
  };

  return (
    <span
      aria-hidden="true"
      data-testid={'img-app-logo-' + slug}
      data-app-brand={showLogo ? 'logo' : 'monogram'}
      style={box}
    >
      {showLogo ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt=""
          width={size}
          height={size}
          onError={() => { if (src) setFailedSources(current => current.includes(src) ? current : [...current, src]); }}
          style={{ width: '100%', height: '100%', objectFit: 'contain' }}
        />
      ) : monogram(name)}
    </span>
  );
}
