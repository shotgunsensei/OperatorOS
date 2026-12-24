'use client';

import { useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { BookOpen, ChevronDown } from 'lucide-react';
import { findHelpPage, HELP_GUIDES, normalizeHelpPagePath } from '@/lib/help';
import { MODULE_GLOSSARY } from '@/lib/help/module-glossary';
import { useModuleAccessLevel } from '@/components/ModuleAccessContext';
import { buildOperatorOSHelpUrl } from '../../../../../packages/modules/navigation.js';
import styles from './ModulePageGuide.module.css';

const firstInvoiceFrames = [
  { file: 'first-customer.webp', width: 513, height: 536, label: '1. Add or choose the customer', description: 'Choose an existing directory customer or enter a name and optional email. Select Add customer and check that the record appears.' },
  { file: 'first-quote.webp', width: 312, height: 259, label: '2. Prepare the quote', description: 'Open Quotes, choose the customer, enter the line item, quantity, unit price and tax, then select Create quote.' },
  { file: 'first-job.webp', width: 328, height: 200, label: '3. Turn accepted work into a job', description: 'Record that the quote was sent and accepted only after those events are confirmed. Select Create job, then Create invoice to keep the records linked.' },
  { file: 'first-payment.webp', width: 328, height: 149, label: '4. Confirm the paid invoice', description: 'When the invoice is delivered, mark it as sent. Once payment has actually been received outside the app, record the payment and confirm Paid and a zero balance. This does not charge a card.' },
] as const;

function TradeFlowKitFirstInvoiceGuide() {
  const [hasOpened, setHasOpened] = useState(false);
  return (
    <details className={styles.visualGuide} data-testid="tradeflowkit-first-invoice-guide"
      onToggle={event => { if (event.currentTarget.open) setHasOpened(true); }}>
      <summary>Show me a customer-to-payment example <ChevronDown size={16} aria-hidden="true" /></summary>
      <p className={styles.description}>Actual workflow screenshots using synthetic practice records. These are examples, not actions or live financial records.</p>
      <ol className={styles.visualSteps}>
        {firstInvoiceFrames.map(step => <li key={step.file}>
          <figure>
            <figcaption><strong>{step.label}</strong><span>{step.description}</span></figcaption>
            {hasOpened && (
              // These real, reviewed workflow crops are locally hosted and captioned.
              // eslint-disable-next-line @next/next/no-img-element
              <img src={`/media/operatoros/workflows/tradeflowkit/${step.file}`} alt="" width={step.width} height={step.height} loading="lazy" decoding="async" />
            )}
          </figure>
        </li>)}
      </ol>
    </details>
  );
}

/** Read-only guidance. Access and workflow results still come from the server. */
export default function ModulePageGuide({ moduleSlug, routePath }: { moduleSlug: string; routePath?: string }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const accessLevel = useModuleAccessLevel();
  const guide = HELP_GUIDES.find(item => item.id === moduleSlug);
  if (!guide) return null;

  const localPath = (pathname ?? '/').replace(/^\/(?:app\/)?(?:apps|modules)\/[a-z0-9-]+/u, '') || '/';
  const currentPath = normalizeHelpPagePath(routePath ?? `${localPath}${search?.size ? `?${search.toString()}` : ''}`) ?? '/';
  const page = findHelpPage(guide, currentPath)
    ?? (currentPath === '/' ? findHelpPage(guide, new URL(guide.startHref).pathname) : null);
  const helpUrl = buildOperatorOSHelpUrl({ module: moduleSlug, page: page?.path ?? currentPath });

  return (
    <aside className={styles.guide} data-module={moduleSlug} data-testid="module-page-guide" aria-label="Page instructions">
      {accessLevel === 'viewer' && <p className={styles.access}>You have view-only access. You can review records. Ask your organization administrator if you need to make changes.</p>}
      <details className={styles.details} key={`${moduleSlug}:${page?.id ?? currentPath}`}>
        <summary><BookOpen size={18} aria-hidden="true" /><span>Step-by-step help{page ? `: ${page.title}` : ` for ${guide.name}`}</span><ChevronDown size={16} aria-hidden="true" /></summary>
        <div className={styles.content}>
          <div>
            <p className={styles.description}>{page?.summary ?? guide.description}</p>
            {page ? <ol>{page.workflow.map((step, index) => <li key={`${index}:${step}`}>{step}</li>)}</ol> : <p>Open the full guide to choose a task and see its instructions.</p>}
            <a href={helpUrl} className={styles.help}>Open full guide</a>
          </div>
          <div className={styles.tips}>
            <strong>Before you leave this page</strong>
            <p>After making a change, check for a saved result or confirmation. A draft or preview still needs review. If a request times out, check the record before trying it again.</p>
            {page?.access && <p><strong>Who can make changes:</strong> {page.access}</p>}
            {page?.notes?.map(note => <p key={note}>{note}</p>)}
            <p>{guide.availability}</p>
            {MODULE_GLOSSARY[moduleSlug] && <dl className={styles.glossary}>{MODULE_GLOSSARY[moduleSlug].map(([term, meaning]) => <div key={term}><dt>{term}</dt><dd>{meaning}</dd></div>)}</dl>}
          </div>
        </div>
        {moduleSlug === 'tradeflowkit' && (currentPath === '/' || /^\/(?:dashboard|customers|quotes|jobs|invoices|payments)(?:[/?#]|$)/u.test(currentPath)) && <TradeFlowKitFirstInvoiceGuide />}
      </details>
    </aside>
  );
}
