'use client';

import { useId, useState } from 'react';
import Link from 'next/link';
import styles from './VoiceRehearsal.module.css';

const scenarios = {
  message: { label: 'Take a message', route: ['Incoming call', 'Business greeting', 'Message for staff'], caller: 'Can someone call me about an appointment?', reply: 'I can take a message for the team. What would you like them to know?' },
  closed: { label: 'After-hours answering', route: ['Incoming call', 'Closed hours', 'Next-business-day follow-up'], caller: 'Can I still reach the office?', reply: 'The office is closed. I can take a message for the team to review when it reopens.' },
} as const;
const callCommandGuideSteps = [
  { image: 'choose-scenario', height: 108, instruction: 'Select After-hours answering in the rehearsal above.' },
  { image: 'read-transcript', height: 279, instruction: 'Select Play sample scenario. Read the numbered route, then compare what the caller asks with what the receptionist says.' },
] as const;
const outCallGuideSteps = [
  { image: 'simulated-ring', height: 112, instruction: 'Select Simulate ring, then select Cancel rehearsal to end the practice callback.' },
  { image: 'end-rehearsal', height: 90, instruction: 'Check that rehearsal was canceled. If Verify my mobile appears below the practice controls, use it when you’re ready to set up real callbacks.' },
] as const;
const messages = { checkIn: 'Hi, this is your check-in call.', reminder: 'This is your scheduled reminder.' } as const;

function RehearsalGuide({ title, product, steps }: {
  title: string;
  product: 'callcommand' | 'outcall';
  steps: readonly { image: string; height: number; instruction: string }[];
}) {
  const [open, setOpen] = useState(false);
  return <details className={styles.guide} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{title}</summary>
    <p><strong>Synthetic example only.</strong> No calls or messages are sent, and no provider, number or payment setup is required.</p>
    <ol>
      {steps.map(step => <li key={step.image}>
        <figure>
          <figcaption>{step.instruction}</figcaption>
          {open && (
            // Sized screenshot crops; captions contain the instructions independently.
            // eslint-disable-next-line @next/next/no-img-element
            <img src={`/media/operatoros/workflows/${product}/${step.image}.webp`} width={358} height={step.height} alt="" loading="lazy" decoding="async" />
          )}
        </figure>
      </li>)}
    </ol>
  </details>;
}

export function CallCommandRehearsal({ businessName = '', draftGreeting = '' }: {
  businessName?: string;
  draftGreeting?: string;
} = {}) {
  const titleId = useId();
  const controlsId = useId();
  const [preset, setPreset] = useState<keyof typeof scenarios>('message');
  const [shown, setShown] = useState(false);
  const example = scenarios[preset];
  const name = businessName.trim();
  const greeting = draftGreeting.trim() || (name ? `Thank you for calling ${name}. I'm your AI receptionist. How can I help?` : '');
  return <section aria-labelledby={titleId} className={styles.rehearsal}>
    <h3 id={titleId}>Rehearse your first call</h3>
    <p>Preview the opening words and a sample response before choosing a number. This rehearsal does not save, send, or place a call.</p>
    <div className={styles.actions} role="group" aria-label="Receptionist example">
      {Object.entries(scenarios).map(([key, item]) =>
        <button key={key} type="button" aria-pressed={key === preset} onClick={() => { setPreset(key as keyof typeof scenarios); setShown(false); }}>{item.label}</button>,
      )}
    </div>
    <ol aria-label="Example call route" className={styles.route}>
      {example.route.map(step => <li key={step}>{step}</li>)}
    </ol>
    <button type="button" aria-controls={controlsId} aria-expanded={shown} onClick={() => setShown(!shown)}>{shown ? 'Hide sample transcript' : 'Play sample scenario'}</button>
    <div id={controlsId} hidden={!shown}>
      <p role="status" className={styles.status}>{shown ? 'Sample transcript shown. No call was placed.' : ''}</p>
      {greeting && <p className={styles.preview}><strong>Opening greeting from your draft:</strong> {greeting}</p>}
      <p><strong>Caller:</strong> {example.caller}</p>
      <p><strong>Receptionist:</strong> {example.reply}</p>
    </div>
    <RehearsalGuide title="Show me the rehearsal" product="callcommand" steps={callCommandGuideSteps} />
  </section>;
}

export function OutCallRehearsal({ nextHref, readyForCall, canWrite }: { nextHref: string; readyForCall: boolean; canWrite: boolean }) {
  const titleId = useId();
  const [message, setMessage] = useState<keyof typeof messages>('checkIn');
  const [stage, setStage] = useState<'preview' | 'ringing' | 'answered' | 'canceled'>('preview');
  return <section aria-labelledby={titleId} className={styles.rehearsal}>
    <h3 id={titleId}>Rehearse a private callback</h3>
    <p>Practice here first. This preview does not place a call, send a text, or play a ringtone.</p>
    <label className={styles.select}>Neutral message
      <select value={message} onChange={event => { setMessage(event.target.value as keyof typeof messages); setStage('preview'); }}>
        <option value="checkIn">Check-in</option><option value="reminder">Reminder</option>
      </select>
    </label>
    <p className={styles.preview}>{messages[message]}</p>
    <div className={styles.actions}>
      {stage === 'ringing' ? <button type="button" onClick={() => setStage('answered')}>Answer rehearsal</button> : <button type="button" onClick={() => setStage('ringing')}>Simulate ring</button>}
      {(stage === 'ringing' || stage === 'answered') && <button type="button" onClick={() => setStage('canceled')}>Cancel rehearsal</button>}
    </div>
    <p role="status" className={styles.status}>{{
      preview: 'Ready to rehearse on this screen.',
      ringing: 'Simulated incoming ring. Your phone is not ringing.',
      answered: 'Rehearsal answered. The preview above is the message you would hear.',
      canceled: 'Rehearsal canceled. No call or text was sent.',
    }[stage]}</p>
    {canWrite && <Link prefetch={false} href={nextHref}>{readyForCall ? 'Open verified-self call setup' : 'Verify my mobile'}</Link>}
    <RehearsalGuide title="Show me the callback rehearsal" product="outcall" steps={outCallGuideSteps} />
  </section>;
}
