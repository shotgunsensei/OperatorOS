'use client';

import { useId, useRef, useState } from 'react';
import { authApi } from '@/lib/auth';
import { brand } from '@/lib/brand';

export default function VerificationRecoveryForm({ initialEmail = '' }: { initialEmail?: string }) {
  const id = useId();
  const [email, setEmail] = useState(initialEmail);
  const [pending, setPending] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef(false);

  async function requestLink(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || submitted) return;
    inFlight.current = true;
    setPending(true);
    setError('');
    try {
      await authApi.requestEmailVerification(email.trim());
      setSubmitted(true);
    } catch (failure: any) {
      setError(failure?.status === 429 || failure?.code === 'RATE_LIMITED'
        ? 'Too many requests. Please wait 15 minutes before trying again.'
        : 'We could not request a verification link right now. Please try again later.');
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return (
    <div style={{ margin: '16px 0', padding: 14, textAlign: 'left', border: `1px solid ${brand.borderSoft}`, borderRadius: 10 }}>
      {submitted ? <p role="status" data-testid="verification-requested" style={{ color: brand.textPrimary, margin: 0, fontSize: 13, lineHeight: 1.6 }}>
        If an eligible unverified account exists, a new link may arrive shortly. Check your inbox and spam folder; use the newest message.
      </p> : <form onSubmit={requestLink} aria-busy={pending}>
        <label htmlFor={id} style={{ display: 'block', color: brand.textPrimary, fontSize: 13, fontWeight: 600, marginBottom: 6 }}>Account email for verification</label>
        <input id={id} type="email" autoComplete="email" required maxLength={255} value={email} disabled={pending} onChange={event => setEmail(event.target.value)}
          style={{ width: '100%', minHeight: 44, padding: '10px 12px', color: brand.textPrimary, border: `1px solid ${brand.borderSoft}`, background: brand.bgPrimary, borderRadius: 8, fontSize: 16, boxSizing: 'border-box' }} />
        {error && <p role="alert" style={{ color: '#ff9c98', fontSize: 13, lineHeight: 1.5 }}>{error}</p>}
        <button type="submit" data-testid="button-request-verification" disabled={pending} style={{ marginTop: 10, width: '100%', minHeight: 44, border: `1px solid ${brand.borderStrong}`, borderRadius: 8, color: brand.accentCyan, background: brand.bgPrimary, fontWeight: 700, cursor: pending ? 'default' : 'pointer' }}>
          {pending ? 'Requesting link...' : 'Request a new verification link'}
        </button>
      </form>}
    </div>
  );
}
