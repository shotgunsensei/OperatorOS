import React from 'react';
import MarketingLayout from '@/components/marketing/MarketingLayout';
import AudienceHome from '@/components/marketing/AudienceHome';
import { serializeJsonLd, softwareApplicationJsonLd } from '@/lib/seo';
import { isPublicTrialAvailable } from '@/lib/public-pricing-mode';

// Evaluate the enrollment flag in the deployed server, not at static build time.
export const dynamic = 'force-dynamic';

export default function MarketingHomePage() {
  return (
    <MarketingLayout testId="page-marketing-home">
      <script
        id="operatoros-software-application-jsonld"
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(softwareApplicationJsonLd) }}
      />
      <AudienceHome trialAvailable={isPublicTrialAvailable()} />
    </MarketingLayout>
  );
}
