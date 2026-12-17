'use client';

import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import styles from './SnapProofTemplateHelp.module.css';

const imageRoot = '/media/operatoros/workflows/snapproofos';
const steps = [
  {
    asset: 'choose.webp', width: 358, height: 88, label: 'Choose a capture guide',
    instruction: 'Select Warranty repair to preview what to record before, during, and after the repair.',
  },
  {
    asset: 'attach.webp', width: 324, height: 261, label: 'Attach it to the right job',
    instruction: 'Choose the exact job by reference and title, then select Apply template. Check that the confirmation names the guide and job you intended.',
  },
  {
    asset: 'capture.webp', width: 358, height: 276, label: 'Find the guide in the field',
    instruction: 'Open Mobile Capture, select the same job, and expand What to capture for this job.',
  },
] as const;

export default function SnapProofTemplateHelp() {
  const [hasOpened, setHasOpened] = useState(false);
  return (
    <details className={styles.help} data-testid="snapproof-template-help"
      onToggle={event => { if (event.currentTarget.open) setHasOpened(true); }}>
      <summary>Show me how to use a template <ChevronDown size={16} aria-hidden="true" /></summary>
      <p>Synthetic practice records</p>
      <ol>
        {steps.map(step => (
          <li key={step.asset}>
            <figure>
              <figcaption><strong>{step.label}</strong><span>{step.instruction}</span></figcaption>
              {hasOpened && (
                // Captions supply the text equivalent for these synthetic UI crops.
                // eslint-disable-next-line @next/next/no-img-element
                <img src={`${imageRoot}/${step.asset}`} width={step.width} height={step.height}
                  alt="" loading="lazy" decoding="async" />
              )}
            </figure>
          </li>
        ))}
      </ol>
    </details>
  );
}
