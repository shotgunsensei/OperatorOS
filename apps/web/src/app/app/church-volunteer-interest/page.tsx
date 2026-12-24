'use client';
import AuthProvider from '@/components/AuthProvider';
import TenantProvider from '@/components/TenantProvider';
import ChurchVolunteerInterest from '@/components/industry/ChurchVolunteerInterest';
export default function Page(){return <AuthProvider><TenantProvider><ChurchVolunteerInterest/></TenantProvider></AuthProvider>;}
