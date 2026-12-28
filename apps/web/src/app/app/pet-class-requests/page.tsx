'use client';
import AuthProvider from '@/components/AuthProvider';
import TenantProvider from '@/components/TenantProvider';
import PetOwnerClassPortal from '@/components/industry/PetOwnerClass';
export default function Page(){return <AuthProvider><TenantProvider><PetOwnerClassPortal/></TenantProvider></AuthProvider>;}
