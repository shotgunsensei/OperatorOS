import { constructionChangeOrder } from './construction-change-order.js';

type Data = Record<string, string | number | boolean | null>;
type Contract = {
  parse: (data: unknown) => Data;
  initial: string;
  managerOnly?: boolean;
  managerWriteOnly?: boolean;
  transitions: Record<string, readonly string[]>;
  parent?: { kind: string; field: string };
  validateState?: (next: { status: string; data: Data }, current?: { status: string; data: Data }) => void;
};

type Field = { max: number; required?: boolean; check?: (input: string) => boolean };
const text = (max: number): Field => ({ max });
const required = (max: number): Field => ({ max, required: true });
const day: Field = { max: 10, required: true, check(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
} };
const record = (schema: Record<string, Field>) => (input: unknown): Record<string, string> => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('INDUSTRY_FIELDS_INVALID');
  const source = input as Record<string, unknown>;
  const keys = Object.keys(source);
  if (keys.length !== Object.keys(schema).length || keys.some(key => !Object.hasOwn(schema, key))) throw new Error('INDUSTRY_FIELDS_INVALID');
  const fields: Record<string, string> = {};
  for (const [name, rule] of Object.entries(schema)) {
    const raw = source[name];
    if (typeof raw !== 'string') throw new Error('INDUSTRY_FIELDS_INVALID');
    const value = raw.trim();
    if (value.length > rule.max || (rule.required && !value) || (rule.check && !rule.check(value))) {
      throw new Error('INDUSTRY_FIELDS_INVALID');
    }
    fields[name] = value;
  }
  return fields;
};
const id: Field = { max: 36, required: true, check: value => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value) };
const project = record({ site: required(180), owner: required(120), targetDate: day });
const permit = record({ projectId: id, authority: required(120), number: text(80), nextDate: day, note: text(550) });
const inspection = record({ permitId: id, date: day, inspector: text(120), result: text(550) });
const closeout = record({ projectId: id, due: day, signedBy: text(120), note: text(550) });
const warranty = record({ projectId: id, reported: day, due: day, contact: required(120), note: text(550), resolution: text(550) });

const optionalDay: Field = { ...day, required: false, check: value => !value || !!day.check?.(value) };
const amountCents: Field={max:9,required:true,check:value=>/^(0|[1-9]\d{0,8})$/.test(value)};
const estimate=record({
  projectId:id, scope:required(1400), laborCents:amountCents, materialCents:amountCents, allowanceCents:amountCents,
  validThrough:day, presentedOn:optionalDay, decidedOn:optionalDay, decisionBy:text(120), approvalRef:text(240),
});
const estimateTerms=['scope','laborCents','materialCents','allowanceCents','validThrough','presentedOn'] as const;
const crewMilestone=record({
  projectId:id, crew:required(120), workArea:required(180), start:day, due:day,
  blocker:text(550), completed:optionalDay, completionNote:text(550), proofRef:text(240),
});
const milestonePlanFields=['crew','workArea','start','due'] as const;
const warrantyVisit=record({
  claimId:id, appointment:day, assignee:required(120), arrival:optionalDay, completed:optionalDay,
  summary:text(750), evidence:text(240),
});

const attempt = record({
  inspectionId: id, occurred: day, inspector: required(120),
  outcome: { max: 20, required: true, check: value => ['passed','corrections_required'].includes(value) },
  findings: required(750), correctionDue: optionalDay,
  reference: text(240),
});

const evidence = record({
  inspectionId: id, observed: day, category: { max: 20, required: true, check: value => ['field_note','photo_reference','report_reference','correction'].includes(value) },
  observation: required(750), reference: text(240),
});

export const constructionContract = {
  change_order_plan: constructionChangeOrder,
  warranty_term: {
    parse: record({projectId:id, starts:day, expires:day, provider:required(140), reference:required(240), terms:required(550)}),
    initial:'recorded', parent:{kind:'project',field:'projectId'}, transitions:{recorded:[]},
    validateState({data}) { if (String(data.expires) < String(data.starts)) throw new Error('Coverage cannot expire before its start date.'); },
  },
  inspection_attempt: {
    parse: attempt, initial: 'recorded', parent: { kind: 'inspection', field: 'inspectionId' },
    transitions: { recorded: [] },
    validateState({ data }, current) {
      if (current) throw new Error('Recorded attempts cannot be edited. Record a separate attempt for a subsequent visit.');
      if (data.outcome === 'corrections_required' && (!data.correctionDue || String(data.correctionDue) < String(data.occurred))) {
        throw new Error('Choose a correction deadline on or after the inspection date.');
      }
      if (data.outcome === 'passed' && data.correctionDue) throw new Error('Clear the correction deadline for a passing attempt.');
    },
  },
  inspection_evidence: {
    parse: evidence, initial: 'recorded', parent: { kind: 'inspection', field: 'inspectionId' },
    transitions: { recorded: [] },
    validateState({ data }, current) {
      if (current) throw new Error('Inspection evidence is append-only. Record a new note to correct the history.');
      if (['photo_reference','report_reference'].includes(String(data.category)) && !data.reference) throw new Error('Enter a document or photo reference for the evidence register.');
    },
  },
  project: {
    parse: project, initial: 'active',
    transitions: { active: ['on_hold'], on_hold: ['active'] },
  },
  permit: {
    parse: permit, initial: 'pending', parent: { kind: 'project', field: 'projectId' },
    transitions: { pending: ['submitted'], submitted: ['issued', 'denied'], denied: ['submitted'], issued: [] },
    validateState({ status, data }) {
      if (status === 'issued' && !data.number) throw new Error('Enter the permit number before recording an issued permit.');
      if (status === 'denied' && !data.note) throw new Error('Record the denial reason or next correction.');
    },
  },
  inspection: {
    parse: inspection, initial: 'scheduled', parent: { kind: 'permit', field: 'permitId' },
    transitions: { scheduled: ['passed', 'failed'], failed: ['scheduled'], passed: [] },
    validateState({ status, data }, current) {
      if (status !== 'scheduled' && !data.result) throw new Error('Record the inspection result or required corrections.');
      if (current?.status === 'passed' && data.result !== current.data.result) throw new Error('A recorded passing result cannot be overwritten.');
    },
  },
  closeout: {
    parse: closeout, initial: 'open', parent: { kind: 'project', field: 'projectId' },
    transitions: { open: ['signed'], signed: [] },
    validateState({ status, data }, current) {
      if (status === 'signed' && !data.signedBy) throw new Error('Enter who signed off on this turnover item.');
      if (current?.status === 'signed' && data.signedBy !== current.data.signedBy) throw new Error('A recorded sign-off cannot be overwritten.');
    },
  },
  crew_milestone: {
    parse:crewMilestone,initial:'scheduled',managerWriteOnly:true,parent:{kind:'project',field:'projectId'},
    transitions:{scheduled:['in_progress','blocked'],in_progress:['blocked','complete'],blocked:['in_progress'],complete:[]},
    validateState({status,data},current) {
      if(String(data.start)>String(data.due))throw new Error('Finish cannot be before the planned start.');
      if(current?.status==='complete')throw new Error('Completed milestones are locked.');
      if(current && current.status!=='scheduled' && milestonePlanFields.some(field=>data[field]!==current.data[field])) {
        throw new Error('The dispatched crew, work area and dates cannot be overwritten.');
      }
      if(status==='blocked' && !data.blocker)throw new Error('Record the hold reason.');
      if(!current && data.blocker)throw new Error('Record holds after adding the milestone.');
      if(current && status!=='blocked' && data.blocker!==current.data.blocker)throw new Error('Keep the last hold reason when resuming the milestone.');
      if(status!=='complete' && (data.completed||data.completionNote||data.proofRef))throw new Error('Record proof only when completing the milestone.');
      if(status==='complete' && (!data.completed||String(data.completed)<String(data.start)||!data.completionNote||!data.proofRef)){
        throw new Error('Provide a completion date on or after the planned start, the work performed, and a proof reference.');
      }
    },
  },
  job_estimate: {
    parse:estimate, initial:'draft', managerOnly:true, parent:{kind:'project',field:'projectId'},
    transitions:{draft:['presented'],presented:['accepted','declined'],accepted:[],declined:[]},
    validateState({status,data},current) {
      const total=['laborCents','materialCents','allowanceCents'].reduce((sum,key)=>sum+Number(data[key]),0);
      if(total<=0 || total>999_999_999) throw new Error('Enter an estimate total from one cent to $9,999,999.99.');
      if(current && ['accepted','declined'].includes(current.status)) throw new Error('A decided estimate is locked. Create a separate revision.');
      if(current?.status==='presented' && (status==='presented'||estimateTerms.some(key=>data[key]!==current.data[key]))) {
        throw new Error('The presented scope and prices are locked. Record a decision or create a revision.');
      }
      if(status==='draft' && data.presentedOn) throw new Error('Enter the presentation date only when recording presentation.');
      if(status!=='draft' && (!data.presentedOn || String(data.presentedOn)>String(data.validThrough))) {
        throw new Error('Record presentation on or before the estimate expires.');
      }
      if(['draft','presented'].includes(status) && (data.decidedOn||data.decisionBy||data.approvalRef)) {
        throw new Error('Record decision details only when accepting or declining the estimate.');
      }
      if(['accepted','declined'].includes(status) && (!data.decidedOn || !data.decisionBy || !data.approvalRef ||
        String(data.decidedOn)<String(data.presentedOn) || (status==='accepted' && String(data.decidedOn)>String(data.validThrough)))) {
        throw new Error('Enter the decision date, name and reference. Acceptance must be within the presented estimate dates.');
      }
    },
  },
  warranty_visit: {
    parse: warrantyVisit, initial:'assigned', parent:{kind:'warranty',field:'claimId'},
    transitions:{assigned:['arrived'],arrived:['completed'],completed:[]},
    validateState({status,data},current) {
      if(current?.status==='completed') throw new Error('A completed visit is immutable. Record a follow-up visit.');
      if(current?.status==='arrived' && ['appointment','assignee','arrival'].some(key=>data[key]!==current.data[key])) {
        throw new Error('The recorded dispatch and arrival cannot be changed after arrival.');
      }
      if(status==='assigned' && (data.arrival || data.completed || data.summary || data.evidence)) {
        throw new Error('Record arrival and completion after dispatch, not when assigning the visit.');
      }
      if(status!=='assigned' && (!data.arrival || String(data.arrival)<String(data.appointment))) {
        throw new Error('Record an arrival date on or after the scheduled visit.');
      }
      if(status==='arrived' && (data.completed || data.summary || data.evidence)) {
        throw new Error('Save work notes and evidence when completing the visit.');
      }
      if(status==='completed' && (!data.completed || String(data.completed)<String(data.arrival) || !data.summary || !data.evidence)) {
        throw new Error('Enter the completion date, work summary, and repair evidence reference.');
      }
    },
  },
  warranty: {
    parse: warranty, initial: 'reported', parent: { kind: 'project', field: 'projectId' },
    transitions: { reported: ['scheduled'], scheduled: ['resolved'], resolved: ['reported'] },
    validateState({ status, data }) {
      if (String(data.due) < String(data.reported)) throw new Error('Follow-up cannot precede the date reported.');
      if (status === 'resolved' && !data.resolution) throw new Error('Record the fix before resolving this warranty callback.');
    },
  },
} satisfies Record<string, Contract>;
