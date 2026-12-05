export const V2_PRICING_VERSION = 'operatoros-v2';

const PLANS = Object.freeze({
  solo: Object.freeze({ label: 'Solo', seatLimit: 1, month: 1_000, year: null }),
  tenant10: Object.freeze({ label: 'Tenant 10', seatLimit: 10, month: 5_000, year: 60_000 }),
  tenant25: Object.freeze({ label: 'Tenant 25', seatLimit: 25, month: 10_000, year: 120_000 }),
  tenant50: Object.freeze({ label: 'Tenant 50', seatLimit: 50, month: 20_000, year: 240_000 }),
});
export type V2PlanKey = keyof typeof PLANS;
export type V2Interval = 'month' | 'year';
export const V2_PLAN_KEYS: readonly V2PlanKey[] = Object.freeze(['solo','tenant10','tenant25','tenant50']);

export const V2_VIP_SUPPORT = Object.freeze({
  priorityFeatureConsideration: true,
  priorityEmailOnboarding: true,
  nextBusinessDayInitialReply: true,
  timeZone: 'America/New_York',
  localHours: Object.freeze(['09:00', '17:00']),
  weekdaysOnly: true,
  excludeObservedFederalHolidays: true,
  resolutionGuaranteed: false,
});

export function getV2PlanQuote(key: unknown, interval: unknown) {
  if (typeof key !== 'string' || !Object.prototype.hasOwnProperty.call(PLANS, key)) return null;
  if (interval !== 'month' && interval !== 'year') return null;
  const planKey = key as V2PlanKey;
  const plan = PLANS[planKey];
  const amountCents = plan[interval];
  if (amountCents === null) return null;
  return Object.freeze({
    version: V2_PRICING_VERSION, key: planKey, label: plan.label, interval, amountCents, currency: 'USD',
    seatLimit: plan.seatLimit, ownerCounts: true, includesAllModules: true,
    prioritySupport: interval === 'year' ? V2_VIP_SUPPORT : null,
  });
}
