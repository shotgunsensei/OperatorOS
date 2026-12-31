'use client';

import { useEffect, useState } from 'react';
import { ArrowRight, Clock3, MailCheck } from 'lucide-react';
import { useAuth } from './AuthProvider';
import { useTenant } from './TenantProvider';
import { DEFAULT_OPERATOROS_NAVIGATION_URLS } from '../../../../packages/modules/navigation.js';
import styles from './TrialConversionNotice.module.css';

const DAY_MS = 24 * 60 * 60 * 1000;

/** The only authority for a conversion prompt is the current signed member
 *  summary. In particular, the presence of an account-level offer, cached
 *  trial on another workspace, or a platform-admin role is not sufficient. */
export function useActiveTrial() {
  const { user, loading: authLoading } = useAuth();
  const { activeTenant, activeRole, tenants, loading: tenantLoading, trialLoading } = useTenant();
  if (!user || authLoading || tenantLoading || trialLoading || !activeTenant || activeRole !== 'owner') return null;
  const membership = tenants?.find(tenant => tenant.id === activeTenant.id && tenant.role === 'owner');
  const trial = membership?.trial;
  if (!trial || !['active', 'expired'].includes(trial.status)) return null;
  const starts = Date.parse(trial.startedAt);
  const ends = Date.parse(trial.endsAt);
  if (!Number.isFinite(starts) || !Number.isFinite(ends) || ends <= starts ||
      !Number.isInteger(trial.durationDays) || trial.durationDays <= 0) return null;
  return trial;
}

export default function TrialConversionNotice({ compact = false, inset = false, testId = 'platform-trial-notice' }: {
  compact?: boolean;
  inset?: boolean;
  testId?: string;
}) {
  const trial = useActiveTrial();
  const { user, loading: authLoading } = useAuth();
  const { activeTenant, activeRole, tenants, loading: tenantLoading, trialLoading } = useTenant();
  const verificationRequired = Boolean(user && !authLoading && !tenantLoading && !trialLoading &&
    activeTenant && activeRole === 'owner' && tenants?.some(t =>
      t.id === activeTenant.id && t.role === 'owner' && t.trialVerificationRequired === true && !t.trial));
  const status = trial?.status;
  const expiresAt = trial?.endsAt;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (status !== 'active' || !expiresAt) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, [status, expiresAt]);

  if (!trial && verificationRequired) return <aside className={`${styles.notice} ${compact ? styles.compact : ''} ${inset ? styles.inset : ''}`}
    data-testid={testId + '-verification'} aria-label="Trial email verification">
    <MailCheck className={styles.icon} size={18} aria-hidden="true" />
    <div className={styles.detail}>
      <div className={styles.summary}><strong>Finish email verification</strong></div>
      <p>Your 30-day trial starts only after eligible email verification. No payment is needed.</p>
    </div>
    <a className={styles.action} href="https://auth.operatoros.net/login?mode=verify-email">Request verification link <ArrowRight size={15} aria-hidden="true" /></a>
  </aside>;
  if (!trial) return null;

  const ends = new Date(trial.endsAt);
  const endDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(ends);
  const expired = trial.status === 'expired';
  const days = Math.max(0, Math.ceil((ends.getTime() - now) / DAY_MS));
  const remaining = expired ? 'Trial ended' : days === 0 ? 'Trial ends today' : `${days} ${days === 1 ? 'day' : 'days'} left`;
  const offer = trial.durationDays === 30 ? '30-day platform trial' : `${trial.durationDays}-day flagship trial`;
  const tone = expired || days <= 3 ? 'urgent' : 'active';

  return <aside className={`${styles.notice} ${compact ? styles.compact : ''} ${inset ? styles.inset : ''}`} data-tone={tone}
    data-testid={testId} aria-label="Subscription trial">
    <Clock3 className={styles.icon} size={18} aria-hidden="true" />
    <div className={styles.detail}>
      <div className={styles.summary}>
        <strong>{offer}</strong>
        <span className={styles.remaining} aria-live="polite">{remaining}</span>
      </div>
      <span className={styles.date}>{expired ? 'Ended' : 'Ends'} <time dateTime={trial.endsAt}>{endDate}</time></span>
      {!compact && <p>{expired
        ? 'Choose a subscription to restore paid access to this workspace.'
        : 'Choose a subscription to keep working after your trial. There is no automatic charge. Metered provider services may have separate fees or setup requirements.'}</p>}
    </div>
    <a className={styles.action} href={DEFAULT_OPERATOROS_NAVIGATION_URLS.billingUrl}>
      {expired ? 'Review subscriptions' : 'View subscription plans'} <ArrowRight size={15} aria-hidden="true" />
    </a>
  </aside>;
}
