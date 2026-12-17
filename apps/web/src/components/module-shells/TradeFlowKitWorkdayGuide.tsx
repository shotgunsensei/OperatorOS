'use client';

import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import styles from './CoreSuiteWorkdayBrief.module.css';

const imageRoot = '/media/operatoros/workflows/tradeflowkit';
const steps = [
  {
    screenshot: 'blocker.webp', width: 336, height: 92,
    label: 'Confirm the permit',
    instruction: 'Select a ranked card to open that exact task. In this example, it opens the permit task for Roof inspection.',
  },
  {
    screenshot: 'finance-unavailable.webp', width: 374, height: 94,
    label: 'Retry financial data',
    instruction: 'If invoice and quote priorities are unavailable, keep working from the delivery cards. Use the retry button when you’re ready to check again.',
  },
  {
    screenshot: 'finance-restored.webp', width: 336, height: 92,
    label: 'Invoice #42 is overdue',
    instruction: 'When financial data returns, overdue invoices can appear beside delivery priorities. Select the invoice’s card to review it.',
  },
] as const;

export default function TradeFlowKitWorkdayGuide() {
  const [hasOpened, setHasOpened] = useState(false);

  return (
    <details className={styles.tradeflowGuide} data-testid="tradeflowkit-workday-guide"
      onToggle={event => { if (event.currentTarget.open) setHasOpened(true); }}>
      <summary>Show me the workday queue <ChevronDown size={16} aria-hidden="true" /></summary>
      <div className={styles.tradeflowGuideBody}>
        <p>Synthetic practice records</p>
        <ol>
          {steps.map(step => (
            <li key={step.screenshot}>
              <figure>
                <figcaption><strong>{step.label}</strong><span>{step.instruction}</span></figcaption>
                {hasOpened && (
                  // These authored crops are sized, optimized screenshots. The caption supplies their text equivalent.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={`${imageRoot}/${step.screenshot}`} width={step.width} height={step.height} alt="" loading="lazy" decoding="async" />
                )}
              </figure>
            </li>
          ))}
        </ol>
      </div>
    </details>
  );
}
