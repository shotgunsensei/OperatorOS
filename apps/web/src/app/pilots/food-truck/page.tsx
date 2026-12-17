import type { Metadata } from 'next';
import { ArrowRight, ClipboardCheck, CookingPot, ReceiptText } from 'lucide-react';
import MarketingLayout from '@/components/marketing/MarketingLayout';
import { buildPublicMetadata } from '@/lib/seo';
import styles from './pilot.module.css';
import ManualDemoEmail from './ManualDemoEmail';

export const metadata: Metadata = {
  ...buildPublicMetadata({
    title: 'Food Truck Ops guided demo | OperatorOS',
    description: 'See a sample food truck cash shift on a phone, from the first order through prep, the original receipt, and drawer close.',
    path: '/pilots/food-truck',
  }),
  robots: { index: false, follow: true },
};

const inbox = 'john@shotgunninjas.com';
const demoSubject = 'Food Truck Ops pilot demo';
const demoBody = 'Hello, I would like to see the Food Truck Ops demo.\n\nTruck or business name:\nTwo times that work for me (include time zone):\n';
const demoEmail = 'mailto:' + inbox + '?subject=' + encodeURIComponent(demoSubject)
  + '&body=' + encodeURIComponent(demoBody);

const stations = [
  { icon: ReceiptText, title: 'Ring an order', text: 'Use a sample menu, quick picks, and modifiers on a phone.' },
  { icon: CookingPot, title: 'Send it to prep', text: 'Follow the paid ticket into the kitchen view, including any recorded allergy note.' },
  { icon: ClipboardCheck, title: 'Close the drawer', text: 'Find the original receipt, count cash, and review the closing record.' },
];

export default function FoodTruckPilotPage() {
  return (
    <MarketingLayout testId="food-truck-pilot">
      <div className={styles.wrap}>
        <section className={styles.hero} aria-labelledby="food-truck-title">
          <div>
            <p className={styles.kicker}>OPERATOROS / FOOD TRUCK OPS</p>
            <h1 id="food-truck-title">From the first order to the drawer close.</h1>
            <p className={styles.intro}>See a ten-minute cash-shift demo on a phone. Follow one sample order from the counter to the kitchen, then find its receipt and close out the shift.</p>
            <a className={styles.request} href={demoEmail}>Email to request a demo <ArrowRight aria-hidden="true" size={20} /></a>
            <p className={styles.meta}>No account or payment required for the demo.</p>
          </div>
          <div className={styles.workflow}>
            <p className={styles.kicker}>THE SAMPLE SHIFT</p>
            <ol>
              {stations.map(({ icon: Icon, title, text }) => (
                <li key={title}>
                  <span className={styles.icon}><Icon size={22} aria-hidden="true" /></span>
                  <div><h2>{title}</h2><p>{text}</p></div>
                </li>
              ))}
            </ol>
          </div>
        </section>
        <section className={styles.details} aria-labelledby="food-truck-about">
          <h2 id="food-truck-about">Is this a good fit for your truck?</h2>
          <p>This guided pilot is for owner-operated trucks that take cash and want a clearer handoff from the counter to the kitchen. The walkthrough uses sample data, not your customer records. This demo does not take payments or sign you up for a subscription.</p>
          <p>If no email draft opens, use your regular inbox and copy these details:</p>
          <ManualDemoEmail inbox={inbox} subject={demoSubject} body={demoBody} />
          <p>Include your truck or business name and two times that work for you, with your time zone.</p>
        </section>
      </div>
    </MarketingLayout>
  );
}
