export const MAX_TASKBAR_PINS = 3;
const KEY = 'operatoros.taskbarPins.v1:';

function normalize(values: unknown): string[] {
  return Array.isArray(values) ? [...new Set(values.filter((id): id is string =>
    typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/.test(id)))].slice(0, MAX_TASKBAR_PINS) : [];
}

export function readTaskbarPins(storage: Pick<Storage, 'getItem'>, scope: string): string[] | null {
  try {
    const value = storage.getItem(KEY + scope);
    if (value === null) return null;
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? normalize(parsed) : null;
  } catch {
    return null;
  }
}

export function saveTaskbarPins(storage: Pick<Storage, 'setItem'>, scope: string, pins: readonly string[]): void {
  try { storage.setItem(KEY + scope, JSON.stringify(normalize(pins))); }
  catch { /* Pins remain available until reload if browser storage is blocked. */ }
}

export function resolveTaskbarApps<T extends { id: string }>(
  apps: readonly T[], fixed: readonly string[] | null, suggested: readonly string[],
): T[] {
  const byId = new Map<string, T>();
  for (const app of apps) if (!byId.has(app.id)) byId.set(app.id, app);
  return [...new Set(fixed ?? suggested)].flatMap(id => {
    const app = byId.get(id);
    return app ? [app] : [];
  }).slice(0, MAX_TASKBAR_PINS);
}

