// A synthetic checkout only: this route never calls Stripe and cannot grant entitlements.
export function fixtureCheckoutEnabled(env: Record<string, string | undefined>): boolean {
  return env.NODE_ENV === 'test' && (env.APP_ENV === undefined || env.APP_ENV === 'test') &&
    env.OPERATOROS_V2_CHECKOUT_FIXTURE === '1' && env.STRIPE_MODE === 'test' && !env.STRIPE_SECRET_KEY;
}

export function fixtureCheckoutOwner(
  tenant: { tenantId: string; role?: string; viaPlatformRole?: boolean } | null,
  allowedTenant: string | undefined,
): boolean {
  return Boolean(allowedTenant && tenant && tenant.role === 'owner' && !tenant.viaPlatformRole && tenant.tenantId === allowedTenant);
}
