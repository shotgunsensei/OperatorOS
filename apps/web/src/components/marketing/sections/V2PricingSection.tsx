import { getV2PlanQuote, V2_PLAN_KEYS } from '@operatoros/sdk';

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

export default function V2PricingSection() {
  return <section id="build-stack" aria-labelledby="operatoros-v2-price-heading"
    style={{ maxWidth: 1160, margin: '0 auto', padding: 'clamp(24px, 6vw, 80px) 20px' }}>
    <header style={{ marginBottom: 28 }}>
      <p>OperatorOS v2</p>
      <h1 id="operatoros-v2-price-heading">Included OperatorOS apps. Pick the seats you need.</h1>
      <p>Solo is for one user. Tenant seats include the organization owner. Independently sold tools are not included.</p>
    </header>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 225px), 1fr))', gap: 16 }}>
      {V2_PLAN_KEYS.map(key => {
        const monthly = getV2PlanQuote(key, 'month');
        const annual = getV2PlanQuote(key, 'year');
        if (!monthly) return null;
        return <article key={key} style={{ border: '1px solid currentColor', borderRadius: 14, padding: 20 }}>
          <h2>{monthly.label}</h2>
          <p>{monthly.seatLimit === 1 ? '1 user' : monthly.seatLimit + ' users, including the owner'}</p>
          <p><strong>{usd.format(monthly.amountCents / 100)}</strong> / month</p>
          {annual && <p><strong>{usd.format(annual.amountCents / 100)}</strong> / year · includes VIP support</p>}
        </article>;
      })}
    </div>
    <h2>VIP support for annual tenants</h2>
    <p>Priority consideration for feature requests, priority email onboarding, and a next-business-day initial response. Support hours are 9 a.m.–5 p.m. Eastern, Monday–Friday, excluding observed U.S. federal holidays. An initial response is not a resolution guarantee.</p>
    <p role="status">New-plan checkout is not open to the public.</p>
  </section>;
}
