'use client';
import AuthProvider from '@/components/AuthProvider';
import TenantProvider from '@/components/TenantProvider';
import PetOwnerReports from '@/components/industry/PetOwnerReports';

// Each private app route owns its providers; the marketing root has none.
export default function Page(){return <AuthProvider><TenantProvider><PetOwnerReports/></TenantProvider></AuthProvider>;}
