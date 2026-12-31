'use client';

import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Loader2, MailCheck, ShieldAlert } from 'lucide-react';
import { authApi } from '@/lib/auth';
import { colors } from '../SaasLayout';
import AccountFlowFrame from './AccountFlowFrame';
import VerificationRecoveryForm from './VerificationRecoveryForm';

export default function VerifyEmailPage({ onSwitch }: { onSwitch: (page: 'login') => void }) {
  const [emailChanged, setEmailChanged] = useState(false);
  const [trialDays, setTrialDays] = useState<number | null>(null);
  const [state, setState] = useState<'working' | 'verified' | 'invalid' | 'missing'>('working');
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const params = new URLSearchParams(window.location.search);
    const token = params.get('token') ?? '';
    if (!token) {
      setState('missing');
      return;
    }
    // Remove the one-use secret before any request or later navigation.
    const url = new URL(window.location.href);
    url.searchParams.delete('token');
    window.history.replaceState(null, '', `${url.pathname}?mode=verify-email`);
    void authApi.confirmEmailVerification(token).then(result => {
      setEmailChanged(Boolean(result.emailChanged));
      // Only show the award returned after successful one-use verification.
      setTrialDays(!result.emailChanged && result.platformTrial?.durationDays === 30 ? 30 : null);
      setState('verified');
    }).catch(() => setState('invalid'));
  }, []);

  const Icon = state === 'working' ? Loader2 : state === 'verified' ? CheckCircle2 : state === 'missing' ? MailCheck : ShieldAlert;
  const title = state === 'working'
    ? 'Verifying your email'
    : state === 'verified'
      ? 'Email verified'
      : state === 'missing' ? 'Verify your account email' : 'This verification link cannot be used';
  const detail = state === 'working'
    ? 'Checking the single-use link with OperatorOS…'
    : state === 'verified'
      ? emailChanged ? 'Your sign-in email has been updated. Sign in with your new email to continue. Your other sessions have been signed out.' : trialDays ? 'Your 30-day free trial has started. Sign in to open your workspace and see the included apps. No payment is required.' : 'Your email is verified. You can now continue to your account.'
      : state === 'missing' ? 'Request your account verification link below. If you already verified your email, continue to sign in.' : 'The link may have expired or already been used. If needed, request a new account verification link below. To restart an email-address change, sign in and use account settings.';

  return (
    <AccountFlowFrame title={title} description={detail} step={state === 'working' ? 'Checking verification' : state === 'verified' ? 'Verification complete' : 'Verification needs attention'}>
      <div data-testid="email-verification-result" role="status" aria-live="polite" style={{ textAlign: 'center' }}>
        <Icon
          size={42}
          aria-hidden="true"
          className={state === 'working' ? 'spin' : undefined}
          color={state === 'invalid' ? colors.accentRed : colors.accentGreen}
          style={{ margin: '0 auto 18px', display: 'block' }}
        />
        {(state === 'invalid' || state === 'missing') && <VerificationRecoveryForm /> }
        {state !== 'working' && (
          <button type="button" data-testid="button-verification-login" onClick={() => onSwitch('login')} style={{ width: '100%', padding: 12, border: 0, borderRadius: 8, background: colors.accent, color: '#fff', fontWeight: 700, cursor: 'pointer' }}>
            {trialDays ? "Sign in and open My Apps" : "Continue to sign in"}
          </button>
        )}
      </div>
    </AccountFlowFrame>
  );
}
