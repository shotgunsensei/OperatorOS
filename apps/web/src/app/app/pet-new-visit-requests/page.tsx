'use client';
import AuthProvider from '@/components/AuthProvider';
import TenantProvider from '@/components/TenantProvider';
import PetNewVisitPortal from '@/components/industry/PetNewVisitRequest';

export default function Page(){return <AuthProvider><TenantProvider><PetNewVisitPortal/></TenantProvider></AuthProvider>;}
