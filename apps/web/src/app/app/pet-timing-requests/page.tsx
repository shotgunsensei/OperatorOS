'use client';
import AuthProvider from '@/components/AuthProvider';
import TenantProvider from '@/components/TenantProvider';
import PetOwnerTimingPortal from '@/components/industry/PetOwnerTiming';

export default function Page(){return <AuthProvider><TenantProvider><PetOwnerTimingPortal/></TenantProvider></AuthProvider>;}
