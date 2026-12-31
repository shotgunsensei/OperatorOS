import React from 'react';
import MarketingLayout from '@/components/marketing/MarketingLayout';
import AudienceHome from '@/components/marketing/AudienceHome';
import { serializeJsonLd, softwareApplicationJsonLd } from '@/lib/seo';
import { isPublicTrialAvailable } from '@/lib/public-pricing-mode';

import { connection } from 'next/server';

export default async function MarketingHomePage() {
  // The browser-hosted offer follows runtime configuration. A static Android
  // export has no server secret or enrollment flag and must not advertise it.
  const mobileExport = process.env.MOBILE_BUILD === '1';
  if (!mobileExport) await connection();
  return (
    <MarketingLayout testId="page-marketing-home">
      <script
        id="operatoros-software-application-jsonld"
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(softwareApplicationJsonLd) }}
      />
      <AudienceHome trialAvailable={!mobileExport && isPublicTrialAvailable()} />
    </MarketingLayout>
  );
}
