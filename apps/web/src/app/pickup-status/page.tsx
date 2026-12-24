import type { Metadata } from 'next';
import CustomerPickupStatus from './CustomerPickupStatus';

export const dynamic='force-dynamic';
export const revalidate=0;
export const metadata:Metadata={title:'Private pickup status | OperatorOS',robots:{index:false,follow:false},referrer:'no-referrer'};
export default function PickupStatusPage(){return <CustomerPickupStatus/>;}
