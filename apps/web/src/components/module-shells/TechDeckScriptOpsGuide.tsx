'use client';

import React, { useState } from 'react';

const steps = [
  { title: 'Match the file version', text: 'Compare the version and SHA-256 in the runbook with the version listed in your Script Ops handoff receipt.' },
  { title: 'Check the original revision', text: 'Open Document revision history below and select Version 1 to compare the earliest saved draft with the receipt.' },
  { title: 'Find the checksum evidence', text: 'Use the evidence link in your original Script Ops receipt to find the matching TechDeck record.' },
] as const;

export function isScriptOpsRunbookDetail(area: string, requestedId: string | undefined, document?: {
  id: string;
  pageType: string;
  tags: readonly string[];
} | null): boolean {
  return Boolean(area === 'runbooks' && requestedId && document?.id === requestedId
    && document.pageType === 'runbook' && document.tags.includes('ninjamation') && document.tags.includes('imported-reference'));
}

export default function TechDeckScriptOpsGuide() {
  const [open, setOpen] = useState(false);
  return (
    <details data-testid="techdeck-scriptops-guide" onToggle={event => setOpen(event.currentTarget.open)}
      style={{ padding: '12px 14px', margin: '0 0 12px', border: '1px solid #315579', borderRadius: 12, color: '#e8f4ff', background: '#0e1e31' }}>
      <summary style={{ cursor: 'pointer', fontWeight: 700, color: '#a7d8ff' }}>How to check this Script Ops handoff</summary>
      {open && <div data-testid="techdeck-scriptops-guide-steps">
        <ol style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 190px), 1fr))', gap: 10, margin: '12px 0', paddingInlineStart: 24 }}>
          {steps.map(step => <li key={step.title} style={{ background: '#172d44', borderRadius: 8, padding: 10 }}>
            <strong>{step.title}</strong>
            <p style={{ margin: '4px 0 0', fontSize: '0.9rem', color: '#c4d8eb' }}>{step.text}</p>
          </li>)}
        </ol>
        <p style={{ margin: 0, fontSize: '0.9rem', color: '#c4d8eb' }}>This guide does not verify the source. Opening a documentation reference does not run the script or approve the runbook.</p>
      </div>}
    </details>
  );
}
