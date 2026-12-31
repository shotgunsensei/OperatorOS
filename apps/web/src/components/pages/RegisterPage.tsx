'use client';

import { useState } from 'react';
import { CheckCircle2, MailCheck, UserRound, LayoutGrid } from 'lucide-react';
import { useAuth } from '../AuthProvider';
import { brand } from '@/lib/brand';
import { colors } from '../SaasLayout';
import AccountFlowFrame from './AccountFlowFrame';
import VerificationRecoveryForm from './VerificationRecoveryForm';

interface RegisterPageProps {
  onSwitch: (page: 'login') => void;
}

export default function RegisterPage({ onSwitch }: RegisterPageProps) {
  const { register } = useAuth();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (password.length < 8) { setError('Password must be at least 8 characters'); return; }
    setLoading(true);
    try {
      await register(email, password, name);
    } catch (err: any) {
      if (err.code === 'REGISTRATION_SUBMITTED') {
        setPassword('');
        setSubmitted(true);
        return;
      }
      setError(err.error || 'We could not create the account. Review the fields and try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <AccountFlowFrame title="Create your OperatorOS account" description={submitted ? "Your request has been processed. Follow the next steps if a verification message arrives." : "Create your account, verify your email, and open My Apps. If eligible, your free evaluation starts automatically after email verification. No subscription is purchased by registering."} step={submitted ? "2 · Check email" : "1 · Account details"}>

        <div aria-label="Account setup steps" style={{display:'grid',gridTemplateColumns:'repeat(3,minmax(0,1fr))',gap:6,margin:'0 0 18px'}}>
          {[{title:'Create account',Icon:UserRound},{title:'Verify email',Icon:MailCheck},{title:'Open My Apps',Icon:LayoutGrid}].map(({title,Icon},index)=><div key={title} style={{display:'grid',justifyItems:'center',alignContent:'start',gap:5,border:'1px solid '+(index===(submitted?1:0)?'#5793be':colors.border),borderRadius:8,background:index===(submitted?1:0)?'#19354a':colors.bg,padding:'9px 4px',color:colors.text,textAlign:'center',fontSize:11,lineHeight:1.25}} aria-current={index===(submitted?1:0)?'step':undefined}><Icon size={18} aria-hidden="true"/><span>{index+1}. {title}</span></div>)}
        </div>

        {submitted ? (
          <div data-testid="register-success" role="status" style={{ textAlign: 'center' }}>
            <CheckCircle2
              size={40}
              color={colors.accentGreen}
              aria-hidden="true"
              style={{ display: 'block', margin: '0 auto 16px' }}
            />
            <h2 style={{fontSize:19,margin:'0 0 8px',color:colors.text}}>Check your email</h2>
            <p style={{ color: colors.text, fontSize: 14, marginBottom: 10 }}>
              If this email is new, your account has been created. Check your inbox for the verification link, then sign in to continue.
            </p><p style={{color:colors.textMuted,fontSize:13,lineHeight:1.6}}>No message yet? Check junk mail or request a new link below. If you already have an account, sign in or use password recovery.
            </p>
            <p style={{color:colors.textMuted,fontSize:12,lineHeight:1.5,margin:'0 0 18px'}}>Verification starts eligible trials automatically. Signing in lets you check your access; it never starts a paid subscription.</p>
            <VerificationRecoveryForm initialEmail={email} />
            <button data-testid="button-go-login" onClick={() => onSwitch('login')}
              style={{ width: '100%', padding: '12px', borderRadius: 8, border: 'none', background: `linear-gradient(135deg, ${brand.accentCyan}, ${brand.accentViolet})`, color: brand.accentInk, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}>
              Sign in
            </button>
          </div>
        ) : (
          <>
        {error && (
          <div data-testid="register-error" role="alert" style={{
            padding: '10px 14px', marginBottom: 16, borderRadius: 8,
            background: 'rgba(248,81,73,0.1)', border: `1px solid ${colors.accentRed}`,
            color: colors.accentRed, fontSize: 13,
          }}>{error}</div>
        )}

        <form onSubmit={handleSubmit} aria-busy={loading}>
          <div style={{ marginBottom: 16 }}>
            <label htmlFor="register-name" style={{ display: 'block', fontSize: 13, fontWeight: 500, marginBottom: 6, color: colors.text }}>Full name</label>
            <input id="register-name" autoComplete="name" data-testid="input-name" type="text" value={name} onChange={e => setName(e.target.value)} required
              style={{ width: '100%', padding: '10px 14px', borderRadius: 8, border: `1px solid ${colors.border}`, background: colors.bg, color: colors.text, fontSize: 14, outline: 'none', boxSizing: 'border-box' }}
              placeholder="Your name" />
          </div>
          <div style={{ marginBottom: 16 }}>
            <label htmlFor="register-email" style={{ display: 'block', fontSize: 13, fontWeight: 500, marginBottom: 6, color: colors.text }}>Email</label>
            <input id="register-email" autoComplete="email" data-testid="input-email" type="email" value={email} onChange={e => setEmail(e.target.value)} required
              style={{ width: '100%', padding: '10px 14px', borderRadius: 8, border: `1px solid ${colors.border}`, background: colors.bg, color: colors.text, fontSize: 14, outline: 'none', boxSizing: 'border-box' }}
              placeholder="you@example.com" />
          </div>
          <div style={{ marginBottom: 24 }}>
            <label htmlFor="register-password" style={{ display: 'block', fontSize: 13, fontWeight: 500, marginBottom: 6, color: colors.text }}>Password</label>
            <input id="register-password" autoComplete="new-password" data-testid="input-password" type="password" value={password} onChange={e => setPassword(e.target.value)} required minLength={8} aria-describedby="register-password-help"
              style={{ width: '100%', padding: '10px 14px', borderRadius: 8, border: `1px solid ${colors.border}`, background: colors.bg, color: colors.text, fontSize: 14, outline: 'none', boxSizing: 'border-box' }}
              placeholder="At least 8 characters" />
            <small id="register-password-help" style={{display:'block',marginTop:7,color:colors.textMuted,lineHeight:1.5}}>Use at least 8 characters. Prefer a unique password for this account.</small>
          </div>
          <button type="submit" data-testid="button-register" disabled={loading}
            style={{ width: '100%', padding: '12px', borderRadius: 8, border: 'none', background: loading ? colors.textDim : `linear-gradient(135deg, ${brand.accentCyan}, ${brand.accentViolet})`, color: brand.accentInk, fontSize: 14, fontWeight: 600, cursor: loading ? 'default' : 'pointer' }}>
            {loading ? 'Creating account...' : 'Create OperatorOS account'}
          </button>
        </form>

        <div style={{ textAlign: 'center', marginTop: 24, fontSize: 13, color: colors.textMuted }}>
          Already have an account?{' '}
          <button data-testid="link-login" onClick={() => onSwitch('login')}
            style={{ background: 'none', border: 'none', color: '#9cc8ff', cursor: 'pointer', fontSize: 13 }}>Sign in</button>
        </div>
          </>
        )}
    </AccountFlowFrame>
  );
}
