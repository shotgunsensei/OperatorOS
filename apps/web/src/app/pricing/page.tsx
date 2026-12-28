import React from 'react';
import type { Metadata } from 'next';
import MarketingLayout from '@/components/marketing/MarketingLayout';
import PricingSection from '@/components/marketing/sections/PricingSection';
import V2PricingSection from '@/components/marketing/sections/V2PricingSection';
import PricingFaq from '@/components/marketing/sections/PricingFaq';
import { marketingPricingFaqs } from '@/lib/marketing-pricing';
import { buildPublicMetadata, serializeJsonLd } from '@/lib/seo';
import { readPricingSelection, type PricingSelectionQuery } from '@/lib/pricing-selection';
import { getPublicBillingCatalog } from '@/lib/pricing-catalog-server';
import { campaignQuery, type PublicQuery } from '@/lib/campaign-query';

import { isV2PublicPricing } from '@/lib/public-pricing-mode';

export async function generateMetadata(): Promise<Metadata> {
  if (isV2PublicPricing()) return buildPublicMetadata({
    title: 'OperatorOS v2 Pricing', description: 'Solo and tenant plans cover included OperatorOS apps. Independently sold tools are separate.', path: '/pricing',
  });
  return buildPublicMetadata({
  title: 'OperatorOS Application Stack Pricing',
  description:
    'Build one monthly Application Stack with a flagship application, five included seats, one organization-wide companion, and clearly priced additional capacity.',
    path: '/pricing',
  });
}

const pricingFaqJsonLd = {
  '@context': 'https://schema.org',
  '@type': 'FAQPage',
  mainEntity: marketingPricingFaqs.map((faq) => ({
    '@type': 'Question',
    name: faq.question,
    acceptedAnswer: {
      '@type': 'Answer',
      text: faq.answer,
    },
  })),
} as const;

/**
 * Public pricing and stack configurator.
 */
export default async function MarketingPricingPage({ searchParams }: { searchParams: Promise<PricingSelectionQuery & PublicQuery> }) {
  if (isV2PublicPricing()) { const query = await searchParams; return <MarketingLayout testId="page-marketing-pricing"><V2PricingSection product={query.product} /></MarketingLayout>; }
  const [query, catalog] = await Promise.all([searchParams, getPublicBillingCatalog()]);
  const selection = readPricingSelection(query);
  return (
    <MarketingLayout testId="page-marketing-pricing">
      <script
        id="operatoros-pricing-faq-jsonld"
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(pricingFaqJsonLd) }}
      />
      <style>{`.pricing-page-root, .pricing-page-root * { box-sizing: border-box; }`}</style>
      <div className="pricing-page-root">
        <PricingSection initialSelection={selection} initialCatalog={catalog} campaign={campaignQuery(query)} />
        <PricingFaq />
      </div>
    </MarketingLayout>
  );
}
