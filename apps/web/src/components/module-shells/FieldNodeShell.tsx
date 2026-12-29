'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, ArrowUpRight, Activity, AlertTriangle, LockKeyhole, MonitorCog, ShieldCheck, RadioTower, Info } from 'lucide-react';
import AppLogo from '@/components/AppLogo';
import { fieldNodeIntroductionPath } from '../../../../../packages/modules/fieldnode.js';
import { DEFAULT_OPERATOROS_NAVIGATION_URLS } from '../../../../../packages/modules/navigation.js';
import styles from './FieldNodeManagement.module.css';

/** The enclosing module host verifies the signed-in user's active tenant grant. */
export default function FieldNodeShell() {
  const [introduction, setIntroduction] = useState('https://fieldnode.operatoros.net/');
  useEffect(() => {
    setIntroduction(fieldNodeIntroductionPath(window.location.hostname, window.location.pathname));
  }, []);
  return (
    <section id="fieldnode-management" className={`fieldnode-management ${styles.management}`} data-testid="fieldnode-management-unavailable">
      <Link className={styles.back} href={DEFAULT_OPERATOROS_NAVIGATION_URLS.appsUrl}><ArrowLeft size={16} aria-hidden="true" /> My Apps</Link>
      <header className={styles.header}>
        <div className={styles.heroCopy}>
          <div className={styles.heroBrand}><AppLogo slug="fieldnode" name="FieldNode" size={54}/><span className={styles.eyebrow}>Your hardware workspace</span></div>
          <h1>Manage my FieldNodes</h1><p>Find the verified device portal, review appliances needing attention and complete pairing with your organization.</p>
          <span className={styles.heroLabel}><RadioTower size={15} aria-hidden="true"/> Remote management is not verified on this screen</span>
        </div>
        {/* Approved editorial asset; never a picture of a paired appliance or evidence of its state. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/app-brand/fieldnode-hero.webp" alt="" width={960} height={540} className={styles.heroArtwork}/>
      </header>
      <section className={styles.status} aria-label="Remote management evidence" role="status">
        <LockKeyhole size={24} aria-hidden="true" />
        <div><strong>This workspace has not verified remote management</strong><p>Check the registered portal status before treating any device as paired or connected. No appliance state is confirmed on this screen.</p><div className={styles.evidence}><span>Device pairing: not verified here</span><span>Connectivity: not verified here</span><span>Local console: use for direct access</span></div></div>
      </section>
      <section className={styles.actions} aria-label="Existing FieldNode portal actions">
        <header className={styles.sectionHeader}><div><span className={styles.eyebrow}>Management portal</span><h2>Choose the next step</h2></div><p>The links below open the existing registered portal. Opening this page does not inspect a device or start a scan.</p></header>
        <div className={styles.actionGrid}>
          <article className={`${styles.actionCard} ${styles.primaryCard}`}><div className={styles.actionTop}><span className={styles.actionIcon}><Activity size={23} aria-hidden="true"/></span><span className={styles.sequence}>Start here</span></div><h3>Registered device status</h3><p>Open the portal to confirm pairing and device state before acting on remote management.</p><Link className={styles.primaryAction} prefetch={false} href="https://fieldnode.operatoros.net/manage/device-status">Check registered device status <ArrowUpRight size={17} aria-hidden="true"/></Link></article>
          <article className={styles.actionCard}><div className={styles.actionTop}><span className={styles.actionIcon}><AlertTriangle size={23} aria-hidden="true"/></span><span className={styles.sequence}>Review exceptions</span></div><h3>Devices needing attention</h3><p>Use the existing portal exception queue to review appliances that may require follow-up.</p><Link className={styles.secondaryAction} prefetch={false} href="https://fieldnode.operatoros.net/manage/device-status/attention">Review devices needing attention <ArrowUpRight size={17} aria-hidden="true"/></Link></article>
          <article className={styles.actionCard}><div className={styles.actionTop}><span className={styles.actionIcon}><MonitorCog size={23} aria-hidden="true"/></span><span className={styles.sequence}>Setup &amp; access</span></div><h3>Pairing and management</h3><p>Open the verified management portal and follow its existing appliance pairing and access requirements.</p><Link className={styles.secondaryAction} prefetch={false} href="https://fieldnode.operatoros.net/manage">Open verified pairing and management <ArrowUpRight size={17} aria-hidden="true"/></Link></article>
        </div>
      </section>
      <section aria-label="FieldNode access and safety" className={styles.safety}>
        <h2>Access and setup essentials</h2>
        <div className={styles.facts}>
          <article><ShieldCheck size={21} aria-hidden="true" /><h3>Free with your account</h3><p>The FieldNode application is available to free and paid OperatorOS accounts.</p></article>
          <article><LockKeyhole size={21} aria-hidden="true" /><h3>Ownership comes first</h3><p>A paid plan or software license does not replace device pairing and access grants.</p></article>
          <article><MonitorCog size={21} aria-hidden="true" /><h3>Keep local access</h3><p>Continue using your appliance&apos;s local console while remote pairing is unavailable.</p></article>
        </div>
      </section>
      <aside className={styles.about}><Info size={21} aria-hidden="true"/><div><strong>Looking for product or hardware information?</strong><p>Learn about FieldNode and hardware purchasing separately from appliance management.</p></div><Link className={styles.secondaryAction} href={introduction}>About FieldNode and hardware purchasing <ArrowUpRight size={17} aria-hidden="true" /></Link></aside>
    </section>
  );
}
