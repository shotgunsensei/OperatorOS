'use client';

import { useTenant } from '@/components/TenantProvider';
import { useModuleAccessLevel } from '@/components/ModuleAccessContext';
import ChurchReadinessWorkspace from './ChurchReadinessWorkspace';

/** Host renders this shell only after its server-backed module entitlement check. */
export default function ChurchReadinessShell(_props: { baseUrl?: string; routePath?: string }) {
  const { activeTenant } = useTenant();
  const access = useModuleAccessLevel();
  if (!activeTenant || !access || access === 'none') {
    return <p role="status">Church Ops is not available for this organization.</p>;
  }
  return <ChurchReadinessWorkspace tenantId={activeTenant.id} canWrite={access === 'manager' || access === 'user'} />;
}
