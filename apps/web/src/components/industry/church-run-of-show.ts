export type ChurchCue = {
  id: string;
  tenantId: string;
  title: string;
  kind: string;
  status: string;
  data: Record<string, string | number | boolean | null>;
};

const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

// A planned clock time is not proof a cue happened. Persisted completion is
// the only thing that moves the first unfinished item forward.
export function getChurchRunOfShow<T extends ChurchCue>(
  service: { id: string; tenantId: string; status: string },
  records: readonly T[],
) {
  const cues = records.filter(row => row.kind === 'service_cue' && row.tenantId === service.tenantId &&
    row.data.serviceId === service.id && (row.status === 'waiting' || row.status === 'done' || row.status === 'skipped'))
    .sort((a, b) => compare(String(a.data.time), String(b.data.time)) || compare(a.title, b.title) || compare(a.id, b.id));
  const waiting = service.status === 'planned' ? cues.filter(row => row.status === 'waiting') : [];
  return { cues, completed: cues.filter(row => row.status === 'done').length, skipped: cues.filter(row=>row.status==='skipped').length, current: waiting[0], next: waiting[1] };
}
