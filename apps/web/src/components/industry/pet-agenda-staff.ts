type Fields = Record<string, string | number | boolean | null | undefined>;
type Visit = { data: Fields };
type Qualification = { id: string; data: Fields; title?: string };

const text = (value: Fields[string]) => typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
const normalized = (value: string) => value.toLowerCase();

export function buildPetAgendaStaff(bookings: readonly Visit[], qualifications: readonly Qualification[]) {
  const byId = new Map(qualifications.map(row => [row.id, row]));
  const keyFor = (booking: Visit) => {
    const qualificationId = text(booking.data.workerQualificationId);
    const worker = text(byId.get(qualificationId)?.data.workerId);
    const name = normalized(text(booking.data.staff));
    if (worker) return 'account:' + worker;
    if (qualificationId) return 'assignment:' + qualificationId;
    return name ? 'name:' + name : '';
  };

  const staff = new Map<string, { name: string; linked: boolean }>();
  for (const booking of bookings) {
    const key = keyFor(booking);
    if (!key || staff.has(key)) continue;
    const qualificationId = text(booking.data.workerQualificationId);
    const name = text(byId.get(qualificationId)?.title) || text(booking.data.staff) || 'Unnamed worker';
    staff.set(key, { name, linked: key.startsWith('account:') });
  }
  const evidence = (key: string) => key.startsWith('account:') ? 'linked staff'
    : key.startsWith('name:') ? 'name only' : 'assignment unverified';
  const group = (key: string, name: string) => normalized(name) + '\0' + evidence(key);
  const counts = new Map<string, number>();
  for (const [key, { name }] of staff) {
    const bucket = group(key, name);
    counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
  }
  const occurrences = new Map<string, number>();
  const options = [...staff.entries()].sort(([a, left], [b, right]) =>
    normalized(left.name).localeCompare(normalized(right.name)) || a.localeCompare(b),
  ).map(([key, { name, linked }]) => {
    const bucket = group(key, name);
    const duplicate = (counts.get(bucket) ?? 0) > 1;
    if (!duplicate && linked) return { key, label: name };
    const number = (occurrences.get(bucket) ?? 0) + 1;
    occurrences.set(bucket, number);
    return { key, label: name + ' (' + evidence(key) + (duplicate ? ' ' + number : '') + ')' };
  });
  return { keyFor, options, labels: new Map(options.map(option => [option.key, option.label])) };
}
