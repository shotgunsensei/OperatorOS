'use client';
import AuthProvider from '@/components/AuthProvider';
import TenantProvider from '@/components/TenantProvider';
import HomeownerSchedulePortal from '@/components/industry/HomeownerSchedulePortal';
export default function Page(){return <AuthProvider><TenantProvider><HomeownerSchedulePortal/></TenantProvider></AuthProvider>;}
