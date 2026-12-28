import Link from 'next/link';
import ChurchVolunteerSelf from '@/components/industry/ChurchVolunteerSelf';

export default function Page() { return <><nav aria-label="Church work navigation" style={{padding:"0.75rem"}}><Link href="/church-work">My Church work</Link></nav><ChurchVolunteerSelf/></>; }
