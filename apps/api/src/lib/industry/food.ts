type Scalar = string | number | boolean | null;
type Data = Record<string, Scalar>;

function exact(raw: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('FOOD_RECORD_INVALID');
  const row = raw as Record<string, unknown>;
  if (Object.keys(row).length !== keys.length || !keys.every(key => Object.hasOwn(row, key))) throw new Error('FOOD_RECORD_INVALID');
  return row;
}
function string(value: unknown, limit: number, required = true) {
  if (typeof value !== 'string' || value.trim().length > limit || (required && !value.trim())) throw new Error('FOOD_TEXT_INVALID');
  return value.trim();
}
function date(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('FOOD_DATE_INVALID');
  const d = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== value) throw new Error('FOOD_DATE_INVALID');
  return value;
}
function time(value: unknown) {
  if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new Error('FOOD_TIME_INVALID');
  return value;
}
function count(value: unknown, minimum: number, nullable = false) {
  if (nullable && value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > 1_000_000) throw new Error('FOOD_COUNT_INVALID');
  return value;
}
function id(value: unknown) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)) throw new Error('FOOD_LINK_INVALID');
  return value;
}

export const foodContract = {
  crew_brief: {
    initial: 'published', transitions: { published: [] },
    parent: { kind: 'service_event', field: 'eventId' },
    parse(raw: unknown): Data {
      const r = exact(raw, ['eventId','revision','instructions']);
      return { eventId: id(r.eventId), revision: count(r.revision, 1), instructions: string(r.instructions, 1200) };
    },
    validateState(_next: {status: string; data: Data}, current?: {status: string; data: Data}) {
      if (current) throw new Error('Published briefs are permanent. Publish a new edition instead.');
    },
  },
  crew_ack: {
    initial: 'acknowledged', transitions: { acknowledged: [] },
    parent: { kind: 'crew_brief', field: 'briefId' },
    parse(raw: unknown): Data {
      const r = exact(raw, ['briefId']);
      return { briefId: id(r.briefId) };
    },
    validateState(_next: {status: string; data: Data}, current?: {status: string; data: Data}) {
      if (current) throw new Error('A recorded acknowledgement cannot be edited.');
    },
  },
  event_actuals: {
    managerOnly: true, initial: 'recorded', transitions: { recorded: [] },
    parent: { kind: 'service_event', field: 'eventId' },
    parse(raw: unknown): Data {
      const keys = ['salesCents','foodCents','laborCents','feesCents'];
      const r = exact(raw, ['eventId',...keys]);
      const result: Data = { eventId: id(r.eventId) };
      for (const key of keys) {
        const n = r[key];
        if (n !== null && (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0 || n > 999999999)) throw new Error('FOOD_ACTUAL_INVALID');
        result[key] = n as number | null;
      }
      if (keys.every(k => result[k] === null)) throw new Error('FOOD_ACTUAL_INVALID');
      return result;
    },
  },
  service_event: {
    initial: 'planned', transitions: { planned: ['prepping', 'cancelled'], prepping: ['serving', 'cancelled'], serving: ['closed'], closed: [], cancelled: [] },
    validateState(next: { status: string; data: Data }, current?: { status: string; data: Data }) {
      if (current?.status === 'closed' || current?.status === 'cancelled') throw new Error('Closed and cancelled events cannot be edited.');
      if (next.status === 'closed' && (next.data.ordersServed === null || !next.data.closeout)) throw new Error('Record the order count and a closeout note before closing service.');
      if (next.status !== 'closed' && (next.data.ordersServed !== null || next.data.closeout)) throw new Error('Actual orders and closeout notes belong to the close-service action.');
    },
    parse(raw: unknown): Data {
      const r = exact(raw, ['date', 'startTime', 'location', 'lead', 'brief', 'ordersServed', 'closeout']);
      return { date: date(r.date), startTime: time(r.startTime), location: string(r.location, 160), lead: string(r.lead, 100), brief: string(r.brief, 700, false), ordersServed: count(r.ordersServed, 0, true), closeout: string(r.closeout, 700, false) };
    },
  },
  prep_item: {
    initial: 'pending', transitions: { pending: ['ready', 'blocked'], blocked: ['pending', 'ready'], ready: ['pending', 'blocked'] },
    parent: { kind: 'service_event', field: 'eventId' },
    validateState(next: { status: string; data: Data }) {
      if (next.status === 'blocked' && !next.data.handoff) throw new Error('Add a handoff explaining what blocks this prep item.');
    },
    parse(raw: unknown): Data {
      const r = exact(raw, ['eventId', 'quantity', 'unit', 'assignedTo', 'handoff']);
      return { eventId: id(r.eventId), quantity: count(r.quantity, 1), unit: string(r.unit, 32), assignedTo: string(r.assignedTo, 100), handoff: string(r.handoff, 700, false) };
    },
  },
} as const;
