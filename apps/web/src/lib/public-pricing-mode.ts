/** Server-selected public offer mode. Keep audience pages and the pricing route on the same mode. */
export const isV2PublicPricing = () => process.env.OPERATOROS_V2_PRICING === '1' || process.env.OPERATOROS_V2_LIVE_CHECKOUT === '1';

export const V2_PUBLIC_PLAN_SCOPE =
  'Solo is for one user. Tenant seats include the organization owner. Independently sold tools are not included.';
export const V2_PUBLIC_CHECKOUT_NOTICE = process.env.OPERATOROS_V2_LIVE_CHECKOUT === '1'
  ? 'Choose your plan, then continue to secure workspace billing.'
  : 'New-plan checkout is not open to the public.';
