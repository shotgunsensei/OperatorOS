import type { CSSProperties } from 'react';
import { getV2PlanQuote, V2_PLAN_KEYS } from '@operatoros/sdk';
import { Check, ChevronRight, Clock3, LockKeyhole, Mail, UserRound, Users } from 'lucide-react';
import { V2_PUBLIC_CHECKOUT_NOTICE, V2_PUBLIC_PLAN_SCOPE } from '@/lib/public-pricing-mode';
import { publicInquiry } from '@/lib/audience-lanes';
import MarketingLink from '../MarketingLink';
import { DEFAULT_OPERATOROS_NAVIGATION_URLS } from '../../../../../../packages/modules/navigation.js';
import styles from './V2PricingSection.module.css';

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
function subscriptionPath(plan?: string, interval?: 'month'|'year') {
  const url = new URL(DEFAULT_OPERATOROS_NAVIGATION_URLS.billingUrl);
  if (plan && interval) { url.searchParams.set('plan', plan); url.searchParams.set('interval', interval); }
  url.hash = 'v2-subscriptions';
  return url.toString();
}


export default function V2PricingSection({ product }: { product?: string | string[] } = {}) {
  const inquiry = publicInquiry(product);
  // Public copy must not promise a trial while enrollment is intentionally disabled.
  const trialAvailable = ['1','true'].includes(String(process.env.OPERATOROS_SELF_SERVICE_TRIALS_ENABLED).toLowerCase()) && (process.env.OPERATOROS_TRIAL_IDENTITY_HMAC_SECRET?.trim().length ?? 0) >= 32;
  return <section id="build-stack" className={styles.pricing} aria-labelledby="operatoros-v2-price-heading">
    <header className={styles.hero}>
      <div className={styles.heroText}>
        <span className={styles.eyebrow}>OPERATOROS / V2 PLAN GUIDE</span>
        <h1 id="operatoros-v2-price-heading">Included OperatorOS apps. Pick the seats you need.</h1>
        <p>{V2_PUBLIC_PLAN_SCOPE}</p>
        {trialAvailable && <p className={styles.trialPromise}><Clock3 size={17} aria-hidden="true"/><span><strong>30 days to try the included platform.</strong> No card required. No automatic paid subscription.</span></p>}
        <div className={styles.heroActions}>
          {trialAvailable && <MarketingLink data-testid="public-trial-hero-cta" href="/login?mode=register&amp;next=%2Fapp">Start your free 30-day trial <ChevronRight size={17} aria-hidden="true"/></MarketingLink>}
          <a href="#v2-plan-comparison">Compare plan prices <ChevronRight size={17} aria-hidden="true"/></a>
          <MarketingLink href={subscriptionPath()}>Go to workspace billing</MarketingLink>
        </div>
      </div>
      <span className={styles.art} aria-hidden="true" style={{'--pricing-art':'url(/app-brand/operatoros-hero.webp)'} as CSSProperties}/>
    </header>
    <div className={styles.notice} role="status"><LockKeyhole size={21} aria-hidden="true"/><div><strong>{V2_PUBLIC_CHECKOUT_NOTICE}</strong><p>Choose a plan and sign in to the organization you own. Checkout availability and the exact price are verified before any payment. Nothing is charged by choosing a plan.</p></div></div>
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
            <div className={styles.annual}>{annual ? <><strong>{usd.format(annual.amountCents / 100)}</strong> / year <small>Save {usd.format((monthly.amountCents * 12 - annual.amountCents) / 100)} vs. monthly billing · VIP support</small></> : <><strong>Monthly only</strong><small>No annual Solo plan offered.</small></>}</div>
            <p className={styles.included}><Check size={16} aria-hidden="true"/>Included OperatorOS apps</p>
            <MarketingLink className={styles.secondaryAction} href={subscriptionPath(key, 'month')}>Choose monthly <ChevronRight size={16} aria-hidden="true"/></MarketingLink>
            {annual && <MarketingLink className={styles.secondaryAction} href={subscriptionPath(key, 'year')}>Choose annual <ChevronRight size={16} aria-hidden="true"/></MarketingLink>}
          </article>;
        })}
      </div>
    </section>
    <div className={styles.infoGrid}>
      <aside className={styles.info} aria-labelledby="v2-evaluation-heading">
        <span className={styles.planIcon}><Clock3 size={21} aria-hidden="true"/></span>
        <h2 id="v2-evaluation-heading">Try the workspace first</h2>
        <p>{trialAvailable ? 'New accounts receive a 30-day trial of the included OperatorOS platform after email verification. No card is required and the trial never starts a paid subscription automatically. Independently sold tools and billed provider services are separate.' : 'Create an account to explore the available workspace and review current subscription options. Independently sold tools and billed provider services are separate.'}</p>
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
