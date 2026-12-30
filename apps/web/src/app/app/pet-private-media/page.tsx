'use client';
import AuthProvider from '@/components/AuthProvider';
import TenantProvider from '@/components/TenantProvider';
import PetPrivateMedia from '@/components/industry/PetPrivateMedia';
export default function Page(){return <AuthProvider><TenantProvider><PetPrivateMedia/></TenantProvider></AuthProvider>;}
