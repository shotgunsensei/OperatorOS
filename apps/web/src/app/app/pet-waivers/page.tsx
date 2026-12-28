'use client';
import AuthProvider from '@/components/AuthProvider';
import TenantProvider from '@/components/TenantProvider';
import PetOwnerWaiver from '@/components/industry/PetOwnerWaiver';
export default function Page(){return <AuthProvider><TenantProvider><PetOwnerWaiver/></TenantProvider></AuthProvider>;}
