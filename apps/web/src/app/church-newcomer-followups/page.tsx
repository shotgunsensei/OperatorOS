'use client';
import Link from 'next/link';
import AuthProvider from '@/components/AuthProvider';
import ChurchNewcomerOwner from '@/components/industry/ChurchNewcomerFollowup';

export default function Page() { return <><nav aria-label="Church work navigation" style={{padding:"0.75rem"}}><Link href="/church-work">My Church work</Link></nav><AuthProvider><ChurchNewcomerOwner/></AuthProvider></>; }
