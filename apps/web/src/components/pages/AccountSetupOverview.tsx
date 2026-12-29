'use client';

import { Building2, CheckCircle2, ChevronRight, LayoutDashboard, Monitor, ShieldCheck, UserRound } from 'lucide-react';
import { setWorkspaceLayout, useWorkspaceLayout } from '@/lib/workspace-layout';
import styles from './AccountSetupOverview.module.css';

type Protection={enabled:boolean;pendingSetup:boolean;recoveryCodesRemaining:number};
type Organization={name:string;role:'owner'|'admin'|'member'|'viewer'|null};
export default function AccountSetupOverview({name,email,organization,organizationLoading,protection,protectionFailed,protectionBusy,onRefreshProtection,onNavigate}:{
  name:string;email:string;organization:Organization|null;organizationLoading:boolean;protection:Protection|null;protectionFailed:boolean;protectionBusy:boolean;
  onRefreshProtection:()=>void;onNavigate:(page:string)=>void;
}){
 const layout=useWorkspaceLayout();
 const focusSection=(id:string)=>{
  const heading=document.getElementById(id);if(!heading)return;
  heading.focus();heading.scrollIntoView({block:'start',behavior:'auto'});
 };
 const security=protection?.enabled?'Enabled':protection?.pendingSetup?'Setup not finished':protection?'Not enabled':protectionFailed?'Unavailable':'Checking…';
 return <section aria-label="OperatorOS account setup" className={styles.overview}>
  <div className={styles.hero} style={{backgroundImage: "linear-gradient(100deg,#071522f5,#0c1a2ada),url('/app-brand/operatoros-hero.webp')"}}>
   <div className={styles.identity}><UserRound size={26} aria-hidden="true"/></div>
   <div className={styles.heroCopy}><small>OPERATOROS / PERSONAL WORKSPACE</small><h2>{name.trim()||'Your OperatorOS account'}</h2><p>{email||'Sign-in address unavailable'}</p></div>
   <button type="button" className={styles.primary} onClick={()=>onNavigate('my-apps')}>Open my apps <ChevronRight size={16} aria-hidden="true"/></button>
  </div>
  <div className={styles.grid}>
   <article className={styles.card}><div className={styles.cardTitle}><UserRound size={20} aria-hidden="true"/><h3>Personal identity</h3></div>
    <strong className={styles.status}>{name.trim()?'Display name saved':'Display name missing'}</strong>
    <p>Review the name your teammates see in assignments and activity. Your sign-in email is managed separately.</p>
    <button type="button" className={styles.action} onClick={()=>focusSection('profile-heading')}>Review personal details <ChevronRight size={16} aria-hidden="true"/></button>
   </article>
   <article className={styles.card}><div className={styles.cardTitle}><ShieldCheck size={20} aria-hidden="true"/><h3>Sign-in protection</h3></div>
    <strong className={styles.status} data-protected={protection?.enabled===true}>{security}{protection?.enabled&&<CheckCircle2 size={17} aria-hidden="true"/>}</strong>
    <p>{protection?.enabled?`${protection.recoveryCodesRemaining} unused recovery codes. ${protection.recoveryCodesRemaining===0?'Review recovery options before losing device access.':'Keep recovery codes stored securely.'}`:protection?.pendingSetup?'Finish authenticator enrollment using the current six-digit code.':protection?'Protect the account with an authenticator app.':'Current protection is not confirmed. Refresh before making an account-security decision.'}</p>
    <div className={styles.actions}><button type="button" className={styles.action} onClick={()=>focusSection('mfa-heading')}>{protection?.enabled?'Manage authenticator':'Review authenticator setup'} <ChevronRight size={16} aria-hidden="true"/></button>
     <button type="button" className={styles.action} disabled={protectionBusy} onClick={onRefreshProtection}>Refresh protection status</button></div>
   </article>
   <article className={styles.card}><div className={styles.cardTitle}><Building2 size={20} aria-hidden="true"/><h3>Current organization</h3></div>
    <strong className={styles.status}>{organizationLoading?'Checking…':organization?.name||'No organization selected'}</strong>
    <p>{organization?.role?`Current membership: ${organization.role}.`:organizationLoading?'Loading your authorized organization.':'Your current membership role is not confirmed.'} Use the workspace header to switch organizations.</p>
    <button type="button" className={styles.action} onClick={()=>onNavigate('my-apps')}>Open authorized workspace <ChevronRight size={16} aria-hidden="true"/></button>
   </article>
   <article className={styles.card}><div className={styles.cardTitle}><LayoutDashboard size={20} aria-hidden="true"/><h3>Workspace appearance</h3></div>
    <p>Choose the actual appearance of your OperatorOS home. This preference applies to this browser, not to other devices or organization access.</p>
    <div className={styles.layout} role="group" aria-label="Workspace home appearance">
     <button type="button" aria-pressed={layout==='desktop'} onClick={()=>setWorkspaceLayout('desktop')}><Monitor size={20} aria-hidden="true"/><strong>Desktop</strong><small>Start menu and taskbar</small></button>
     <button type="button" aria-pressed={layout==='standard'} onClick={()=>setWorkspaceLayout('standard')}><LayoutDashboard size={20} aria-hidden="true"/><strong>Standard</strong><small>Traditional app list</small></button>
    </div>
    <button type="button" className={styles.action} onClick={()=>onNavigate('my-apps')}>Open selected workspace appearance <ChevronRight size={16} aria-hidden="true"/></button>
   </article>
  </div>
  <nav aria-label="Account setup shortcuts" className={styles.shortcuts}>
   <button type="button" className={styles.action} onClick={()=>focusSection('email-heading')}>Sign-in email</button>
   <button type="button" className={styles.action} onClick={()=>focusSection('password-heading')}>Password</button>
   <button type="button" className={styles.action} onClick={()=>focusSection('sessions-heading')}>Active browsers</button>
  </nav>
 </section>;
}