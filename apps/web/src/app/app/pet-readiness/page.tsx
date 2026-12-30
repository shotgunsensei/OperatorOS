'use client';
import AuthProvider from '@/components/AuthProvider';
import TenantProvider from '@/components/TenantProvider';
import PetOwnerReadiness from '@/components/industry/PetOwnerReadiness';
export default function Page(){return <AuthProvider><TenantProvider><PetOwnerReadiness/></TenantProvider></AuthProvider>;}
