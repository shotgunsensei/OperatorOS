type Data = Record<string, string | number | boolean | null>;
type Stage = {status:string; data:Data};

function strict(raw: unknown, keys: readonly string[]): Data {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('PROPERTY_FIELDS_INVALID');
  const row = raw as Data;
  if (Object.keys(row).length !== keys.length || keys.some(key => !Object.hasOwn(row,key))) throw new Error('PROPERTY_FIELDS_INVALID');
  return row;
}
function required(value: Data[string], max: number) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) throw new Error('PROPERTY_FIELDS_INVALID');
  return value.trim();
}
function optional(value: Data[string], max: number) {
  return value === null ? null : required(value,max);
}
function date(value: Data[string]) {
  const day = required(value,10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('PROPERTY_DATE_INVALID');
  const parsed = new Date(day + 'T00:00:00Z');
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day) throw new Error('PROPERTY_DATE_INVALID');
  return day;
}
function parseRequest(raw:unknown):Data {
  const r = strict(raw, ['unitId','category','priority','description','dueDate','assignee','scheduledDate','resolution','reviewNote']);
  const priority = required(r.priority,20);
  const category = required(r.category,24);
  if (!['urgent','standard','planned'].includes(priority) ||
      !['plumbing','electrical','exterior','grounds','common_area','other'].includes(category)) throw new Error('PROPERTY_TRIAGE_INVALID');
  return {
    unitId:required(r.unitId,36), category, priority,
    description:required(r.description,2000), dueDate:date(r.dueDate),
    assignee:optional(r.assignee,120),
    scheduledDate:r.scheduledDate === null ? null : date(r.scheduledDate),
    resolution:optional(r.resolution,2000),
    reviewNote:optional(r.reviewNote,1000),
  };
}
function validateRequest(next:Stage, current?:Stage) {
  if (current && current.data.unitId !== next.data.unitId) throw new Error('An existing order cannot be moved to another unit.');
  const { assignee, scheduledDate, resolution, reviewNote } = next.data;
  if (next.status === 'reported' ? assignee !== null : !assignee) throw new Error('Assign a responsible staff member or vendor before advancing.');
  const scheduled = ['scheduled','awaiting_acceptance','accepted'].includes(next.status);
  if (scheduled ? !scheduledDate : scheduledDate !== null) throw new Error('Set the scheduled work date at the scheduling step.');
  const resolved = ['awaiting_acceptance','accepted'].includes(next.status);
  if (resolved ? !resolution : resolution !== null) throw new Error('Describe what was completed before submitting a resolution.');
  if ((next.status === 'accepted' || (current?.status === 'awaiting_acceptance' && next.status === 'scheduled')) && !reviewNote) throw new Error('Write a review note before accepting or returning the work.');
  if (!scheduled && reviewNote !== null) throw new Error('Review notes can only be saved once work has been scheduled.');
  if (current?.status === 'accepted' && Object.keys(next.data).some(key => next.data[key] !== current.data[key])) throw new Error('Accepted work details cannot be altered.');
}

export const propertyContract = {
  board_decision: {
    initial:'recorded', managerOnly:true, transitions:{recorded:[]},parent:{kind:'maintenance',field:'workOrderId'},
    parse(raw:unknown):Data {
      const r=strict(raw,['workOrderId','reference','decidedOn','outcome','direction']);
      const outcome=required(r.outcome,24);
      if(!['authorized','deferred','declined'].includes(outcome))throw new Error('PROPERTY_DECISION_OUTCOME_INVALID');
      return {workOrderId:required(r.workOrderId,36),reference:required(r.reference,100),decidedOn:date(r.decidedOn),outcome,direction:required(r.direction,500)};
    },
    validateState(_next:Stage,current?:Stage){if(current)throw new Error('Recorded board decisions cannot be edited. Record a later decision to supersede one.');},
  },
  unit: {
    parse(raw:unknown):Data {
      const row = strict(raw, ['propertyName','unitCode']);
      return {propertyName:required(row.propertyName,120),unitCode:required(row.unitCode,48)};
    },
    initial:'active',
    transitions:{active:[]},
  },
  maintenance: {
    parse:parseRequest,
    initial:'reported',
    transitions:{reported:['assigned'],assigned:['scheduled'],scheduled:['awaiting_acceptance'],awaiting_acceptance:['accepted','scheduled'],accepted:[]},
    parent:{kind:'unit',field:'unitId'},
    validateState:validateRequest,
  },
};

/** A staff completion submits evidence. Deciding or rewriting that review is a manager action. */
export function propertyReviewRequiresManager(kind:string,currentStatus:string):boolean {
  return kind==='maintenance'&&['awaiting_acceptance','accepted'].includes(currentStatus);
}
