import React from 'react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import MarketingLayout from '@/components/marketing/MarketingLayout';
import AudienceDetail from '@/components/marketing/AudienceDetail';
import { AUDIENCE_LANES, audienceFaqs, findAudienceLane, lanePath, lanePricingLabel } from '@/lib/audience-lanes';
import { buildPublicMetadata, serializeJsonLd } from '@/lib/seo';
import { getPublicBillingCatalog } from '@/lib/pricing-catalog-server';
import { campaignQuery, withCampaign, type PublicQuery } from '@/lib/campaign-query';
import { lanePricingPath } from '@/lib/audience-lanes';
import { pricingAccountPath, readPricingSelection } from '@/lib/pricing-selection';
import { isV2PublicPricing } from '@/lib/public-pricing-mode';

type Props = { params: Promise<{ audience: string }>; searchParams: Promise<PublicQuery> };
export const dynamicParams = false;
export const generateStaticParams = () => AUDIENCE_LANES.map(lane => ({ audience: lane.slug }));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const lane = findAudienceLane((await params).audience);
  if (!lane) return {};
  return buildPublicMetadata({ title: `${lane.product} for ${lane.audience} | OperatorOS`, description: lane.intro, path: lanePath(lane), imagePath: `/media/audiences/${lane.slug}-social.png`, imageAlt: `${lane.product}: ${lane.cardTitle}` });
}

export default async function AudiencePage({ params, searchParams }: Props) {
  const lane = findAudienceLane((await params).audience);
  if (!lane) notFound();
  const v2Pricing = isV2PublicPricing();
  const [query, catalog] = await Promise.all([searchParams, v2Pricing ? Promise.resolve(null) : getPublicBillingCatalog()]);
  const campaign = campaignQuery(query);
  const faqs = audienceFaqs(lane, v2Pricing);
  const faq = { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: faqs.map(item => ({ '@type': 'Question', name: item.question, acceptedAnswer: { '@type': 'Answer', text: item.answer } })) };
  return <MarketingLayout testId={`page-marketing-${lane.slug}`} conversion={{
    label: lanePricingLabel(lane, v2Pricing), pricingPath: withCampaign(lanePricingPath(lane), campaign),
    signInPath: pricingAccountPath(readPricingSelection({product: lane.productKey}), 'login', campaign),
  }}><script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(faq) }} /><AudienceDetail lane={lane} catalog={catalog} campaign={campaign} v2Pricing={v2Pricing} faqs={faqs} /></MarketingLayout>;
}
