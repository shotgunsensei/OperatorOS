type ExistingPlan = {
  kind: string;
  title: string;
  status: string;
  tenantId: string;
  data: Record<string, string | number | boolean | null>;
};

type TemplateSchedule = {
  tenantId: string;
  title: string;
  time: string;
  location: string;
  weeklyDay: string;
};

const civilDate = /^\d{4}-\d{2}-\d{2}$/;
const normalize = (text: unknown) => String(text ?? '').trim().toLowerCase();

// Date-only UTC arithmetic keeps civil recurrence independent of the
// browser timezone and DST. Do not convert the chosen local clock time.
export function churchTemplateDates(today: string, schedule: TemplateSchedule, records: readonly ExistingPlan[]) {
  if (!civilDate.test(today) || !/^[0-6]$/.test(schedule.weeklyDay)) return [];
  const cursor = new Date(today + 'T00:00:00Z');
  if (!Number.isFinite(cursor.getTime()) || cursor.toISOString().slice(0,10) !== today) return [];
  const weekday = Number(schedule.weeklyDay);
  cursor.setUTCDate(cursor.getUTCDate() + (weekday - cursor.getUTCDay() + 7) % 7);
  const dates: { date: string; occupied: boolean }[] = [];
  for (let i = 0; i < 4; i++) {
    const date = cursor.toISOString().slice(0,10);
    if (!civilDate.test(date)) break;
    const occupied = records.some(row => row.tenantId === schedule.tenantId && row.kind === 'service' &&
      (row.status === 'planned' || row.status === 'completed') && row.data.date === date &&
      row.data.time === schedule.time && normalize(row.title) === normalize(schedule.title) &&
      normalize(row.data.location) === normalize(schedule.location));
    dates.push({ date, occupied });
    cursor.setUTCDate(cursor.getUTCDate() + 7);
  }
  return dates;
}
