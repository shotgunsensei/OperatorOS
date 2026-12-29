import type { CSSProperties } from 'react';
import { getV2PlanQuote, V2_PLAN_KEYS } from '@operatoros/sdk';
import { Check, ChevronRight, Clock3, LockKeyhole, Mail, UserRound, Users } from 'lucide-react';
import { V2_PUBLIC_CHECKOUT_NOTICE, V2_PUBLIC_PLAN_SCOPE } from '@/lib/public-pricing-mode';
import { publicInquiry } from '@/lib/audience-lanes';
import MarketingLink from '../MarketingLink';
import styles from './V2PricingSection.module.css';

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

export default function V2PricingSection({ product }: { product?: string | string[] } = {}) {
  const inquiry = publicInquiry(product);
  return <section id="build-stack" className={styles.pricing} aria-labelledby="operatoros-v2-price-heading">
    <header className={styles.hero}>
      <div className={styles.heroText}>
        <span className={styles.eyebrow}>OPERATOROS / V2 PLAN GUIDE</span>
        <h1 id="operatoros-v2-price-heading">Included OperatorOS apps. Pick the seats you need.</h1>
        <p>{V2_PUBLIC_PLAN_SCOPE}</p>
        <div className={styles.heroActions}><a href="#v2-plan-comparison">Compare plan prices <ChevronRight size={17} aria-hidden="true"/></a><a href="#public-inquiry-heading">Ask about availability</a></div>
      </div>
      <span className={styles.art} aria-hidden="true" style={{'--pricing-art':'url(/app-brand/operatoros-hero.webp)'} as CSSProperties}/>
    </header>
    <div className={styles.notice} role="status"><LockKeyhole size={21} aria-hidden="true"/><div><strong>{V2_PUBLIC_CHECKOUT_NOTICE}</strong><p>These are plan prices for comparison, not a checkout or payment confirmation. Ask about current availability before purchasing.</p></div></div>
    <section id="v2-plan-comparison" aria-labelledby="v2-plan-title" className={styles.planSection}>
      <div className={styles.sectionTitle}><span className={styles.eyebrow}>ONE USER OR A TEAM</span><h2 id="v2-plan-title">Compare the plans</h2><p>Monthly base prices in USD, with annual options where offered. Choose by the number of users in the organization.</p></div>
      <div className={styles.planGrid}>
        {V2_PLAN_KEYS.map(key => {
          const monthly = getV2PlanQuote(key, 'month');
          const annual = getV2PlanQuote(key, 'year');
          if (!monthly) return null;
          return <article key={key} className={styles.plan} data-plan={key}>
            <div className={styles.planIdentity}><span className={styles.planIcon}>{monthly.seatLimit === 1 ? <UserRound size={21} aria-hidden="true"/> : <Users size={21} aria-hidden="true"/>}</span><span className={styles.eyebrow}>{monthly.seatLimit === 1 ? 'INDIVIDUAL' : 'ORGANIZATION'}</span></div>
            <h3>{monthly.label}</h3>
            <p className={styles.seats}>{monthly.seatLimit === 1 ? '1 user' : monthly.seatLimit + ' users, including the owner'}</p>
            <div className={styles.amount}><strong>{usd.format(monthly.amountCents / 100)}</strong><span> / month</span></div>
            <div className={styles.annual}>{annual ? <><strong>{usd.format(annual.amountCents / 100)}</strong> / year <small>Includes VIP support</small></> : <><strong>Monthly only</strong><small>No annual Solo plan offered.</small></>}</div>
            <p className={styles.included}><Check size={16} aria-hidden="true"/>Included OperatorOS apps</p>
          </article>;
        })}
      </div>
    </section>
    <div className={styles.infoGrid}>
      <aside className={styles.info} aria-labelledby="v2-evaluation-heading">
        <span className={styles.planIcon}><Clock3 size={21} aria-hidden="true"/></span>
        <h2 id="v2-evaluation-heading">Try the workspace first</h2>
        <p>Existing eligible verified accounts can see the seven-day flagship evaluation in My Apps for TradeFlowKit, TechDeck and PulseDesk. The personal-workspace trial is separate from these paid v2 plans, and eligibility is checked after sign-in. No payment is started here.</p>
        <MarketingLink className={styles.secondaryAction} href="/login?mode=register&amp;next=%2Fapp">Create an account <ChevronRight size={16} aria-hidden="true"/></MarketingLink>
        <MarketingLink className={styles.textAction} href="/login?next=%2Fapp">Already have an account? Sign in</MarketingLink>
      </aside>
      <aside className={styles.info} aria-labelledby="v2-vip-heading">
        <span className={styles.planIcon}><Check size={21} aria-hidden="true"/></span>
        <h2 id="v2-vip-heading">VIP support for annual tenants</h2>
        <ul><li>Priority consideration for feature requests</li><li>Priority email onboarding</li><li>Next-business-day initial response</li></ul>
        <p>Support hours: 9 a.m.–5 p.m. Eastern, Monday–Friday, excluding observed U.S. federal holidays. An initial response is not a resolution guarantee.</p>
      </aside>
    </div>
    <aside className={styles.inquiry} aria-labelledby="public-inquiry-heading">
      <div><span className={styles.eyebrow}>ASK ABOUT YOUR ORGANIZATION</span><h2 id="public-inquiry-heading">Interested in {inquiry.product}?</h2>
      <p>Ask about fit, current availability, or a demonstration. This opens your email app; nothing is submitted and no purchase is created.</p></div>
      <div className={styles.inquiryAction}><a data-testid="public-inquiry-cta" href={inquiry.href}><Mail size={17} aria-hidden="true"/>Email about {inquiry.product}</a><p>john@shotgunninjas.com</p></div>
    </aside>
  </section>;
}
