'use client';
import { useTenant } from '@/components/TenantProvider';
import { useModuleAccessLevel } from '@/components/ModuleAccessContext';
import ConsignmentIntakeWorkspace from './ConsignmentIntakeWorkspace';

export default function ConsignmentIntakeShell(_props: { baseUrl?: string; routePath?: string }) {
  const { activeTenant } = useTenant();
  const access = useModuleAccessLevel();
  if (!activeTenant || !access || access === 'none') return <p role="status">Consignment is not available for this organization.</p>;
  return <ConsignmentIntakeWorkspace key={activeTenant.id} tenantId={activeTenant.id} canWrite={access === 'manager' || access === 'user'} />;
}
