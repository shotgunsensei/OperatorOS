'use client';
import AuthProvider from '@/components/AuthProvider';
import TenantProvider from '@/components/TenantProvider';
import ConsignorPortal from '@/components/industry/ConsignorPortal';
export default function Page(){return <AuthProvider><TenantProvider><ConsignorPortal/></TenantProvider></AuthProvider>;}
