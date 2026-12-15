'use client';

import React from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { readPricingSelection, pricingAccountPath, pricingSelectionPath } from '@/lib/pricing-selection';
import { campaignQuery, withCampaign, type PublicQuery } from '@/lib/campaign-query';
import Link from '@/components/marketing/MarketingLink';
import OperatorLogo from '../brand/OperatorLogo';
import { brand } from '@/lib/design-tokens';
import { DEFAULT_OPERATOROS_NAVIGATION_URLS } from '../../../../../packages/modules/navigation.js';

const COL_PRODUCT = [
  { href: '/modules', label: 'Applications' },
  { href: '/ecosystem', label: 'Ecosystem' },
  { href: '/pricing', label: 'Pricing' },
  { href: '/how-it-works', label: 'How it works' },
  { href: '/help', label: 'Help Center' },
  { href: 'https://newtab.operatoros.net/', label: 'Chrome New Tab Extension', external: true },
];

const COL_MODULES = [
  { href: '/for/trades', label: 'TradeFlowKit' },
  { href: '/for/healthcare-legal', label: 'PulseDesk' },
  { href: '/for/msps', label: 'TechDeck' },
];

const COL_ACTIONS = [
  { href: '/login', label: 'Sign in' },
  { href: DEFAULT_OPERATOROS_NAVIGATION_URLS.appsUrl, label: 'Open console' },
  { href: '/modules', label: 'View applications' },
  { href: '/help', label: 'Help and support' },
  { href: 'https://operatoros.net/john', label: 'Contact', external: true },
];

const COL_LEGAL = [
  { href: '/privacy', label: 'Privacy' },
  { href: '/terms', label: 'Terms' },
  { href: '/messaging', label: 'SMS Communications' },
];

/**
 * MarketingFooter — closes the public layout with brand identity,
 * link columns, and the "Powered by Shotgun Ninjas Productions" attribution.
 */
export default function MarketingFooter({ conversion }: { conversion?: { pricingPath: string; signInPath: string } }) {
  const pathname = usePathname();
  const params = useSearchParams();
  const query: PublicQuery = {};
  params.forEach((_value, key) => { const values = params.getAll(key); query[key] = values.length === 1 ? values[0] : values; });
  const selection = pathname === '/pricing' ? readPricingSelection(query) : null;
  const campaign = campaignQuery(query);
  const signInPath = conversion?.signInPath ?? (selection ? pricingAccountPath(selection, 'login', campaign) : '/login');
  const pricingPath = conversion?.pricingPath ?? (selection ? withCampaign(pricingSelectionPath(selection), campaign) : '/pricing');
  const year = new Date().getFullYear();
  return (
    <footer
      data-testid="marketing-footer"
      style={{
        marginTop: 64,
        borderTop: `1px solid ${brand.borderSoft}`,
        background: brand.bgPrimary,
        color: brand.textSecondary,
      }}
    >
      <div
        style={{
          maxWidth: brand.contentMaxWidth,
          margin: '0 auto',
          padding: '48px 24px 24px',
          display: 'grid',
          gridTemplateColumns: 'minmax(0, 1.7fr) repeat(4, minmax(0, 1fr))',
          gap: 32,
        }}
      >
        <div>
          <OperatorLogo size={32} wordmarkSize={16} />
          <p
            style={{
              marginTop: 14,
              fontSize: 13,
              lineHeight: 1.6,
              color: brand.textSecondary,
              maxWidth: 320,
            }}
          >
            One calm home base for your business tools. One sign-in. Every operation.
          </p>
        </div>

        <FooterColumn title="Product" links={COL_PRODUCT.map(link => link.href === '/pricing' ? {...link, href:pricingPath} : link)} />
        <FooterColumn title="Applications" links={COL_MODULES} />
        <FooterColumn title="Actions" links={COL_ACTIONS.map(link => link.href === '/login' ? {...link, href:signInPath} : link)} />
        <FooterColumn title="Legal" links={COL_LEGAL} />
      </div>

      <div
        style={{
          maxWidth: brand.contentMaxWidth,
          margin: '0 auto',
          padding: '16px 24px',
          borderTop: `1px solid ${brand.borderSoft}`,
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 8,
          fontSize: 12,
          color: brand.textSecondary,
        }}
      >
        <span>© {year} OperatorOS. All rights reserved.</span>
        <span data-testid="footer-attribution">
          Powered by{' '}
          <a
            href="https://shotgunninjas.com"
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: brand.textSecondary, fontWeight: 600 }}
          >
            Shotgun Ninjas Productions
          </a>
        </span>
      </div>

      <style
        dangerouslySetInnerHTML={{
          __html: `
        @media (max-width: 767px) {
          [data-testid="marketing-footer"] > div:first-child {
            grid-template-columns: 1fr 1fr !important;
          }
        }
        @media (max-width: 480px) {
          [data-testid="marketing-footer"] > div:first-child {
            grid-template-columns: 1fr !important;
          }
        }
      `,
        }}
      />
    </footer>
  );
}

function FooterColumn({
  title,
  links,
}: {
  title: string;
  links: { href: string; label: string; external?: boolean }[];
}) {
  const linkStyle = {
    color: brand.textSecondary,
    textDecoration: 'none',
    fontSize: 13,
    transition: 'color 0.15s ease',
  } as const;
  return (
    <div data-testid={`footer-column-${title.toLowerCase()}`}>
      <h3
        style={{
          fontFamily: brand.fontDisplay,
          fontSize: 12,
          fontWeight: 600,
          color: brand.textPrimary,
          textTransform: 'uppercase',
          letterSpacing: '0.08em',
          marginBottom: 12,
          marginTop: 0,
        }}
      >
        {title}
      </h3>
      <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8 }}>
        {links.map((l) => (
          <li key={`${title}-${l.label}`}>
            {l.external ? (
              <a href={l.href} style={linkStyle}>
                {l.label}
              </a>
            ) : (
              <Link href={l.href} style={linkStyle}>
                {l.label}
              </Link>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
