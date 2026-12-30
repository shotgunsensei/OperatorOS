// Symbolic console tabs only, never caller-selected redirect URLs. Keep the
// client launcher and legacy canonical-host redirect on this same allowlist.
export const LINKABLE_CONSOLE_PAGES = new Set([
  'my-apps',
  'customer-workspace',
  'apps',
  'billing',
  'settings',
  'command-center',
  'tenant-users',
  'tenant-modules',
  'tenant-billing',
  'tenant-settings',
  'tenant-shared-services',
]);
