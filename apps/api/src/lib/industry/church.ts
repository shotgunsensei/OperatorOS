type Data = Record<string, string | number | boolean | null>;
type Contract = {
  parse: (data: unknown) => Data;
  initial: string;
  transitions: Record<string, readonly string[]>;
  managerWriteOnly?: boolean;
  managerOnly?: boolean;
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
const optionalId:Field={max:36,check:value=>!value||!!id.check?.(value)};
const durationMinutes:Field={max:3,check:value=>value===''||/^[1-9]\d{0,2}$/.test(value)&&Number(value)<=720};
const serviceFields = record({
  durationMinutes,
  recurringCampusId:optionalId,recurringSeriesId:optionalId,recurringVersionId:optionalId,recurringDate:{...day,required:false,check:value=>!value||!!day.check?.(value)},
  date: day, time: { max: 5, required: true, check: value => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value) },
  location: required(120), handoff: text(600),
});
const provenance=['recurringCampusId','recurringSeriesId','recurringVersionId','recurringDate'] as const;
const service=(input:unknown)=>{
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('INDUSTRY_FIELDS_INVALID');
  const data=serviceFields({durationMinutes:'',recurringCampusId:'',recurringSeriesId:'',recurringVersionId:'',recurringDate:'',...input});
  if(!data.durationMinutes)delete data.durationMinutes;
  if(provenance.every(key=>!data[key]))for(const key of provenance)delete data[key];
  else if(provenance.some(key=>!data[key]))throw new Error('INDUSTRY_FIELDS_INVALID');
  return data;
};
const volunteer = record({ team: required(90), roleNotes: text(300) });
const qualificationCode:Field={max:32,check:value=>!value||/^[A-Z][A-Z0-9_-]{1,31}$/.test(value)};
const coverageFields = record({ serviceId:id,assignment:text(160),handoff:text(400),
  volunteerId:{max:36,check:value=>!value||id.check!(value)},qualificationCode });
const coverage=(input:unknown)=>{
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('INDUSTRY_FIELDS_INVALID');
  const data=coverageFields({volunteerId:'',qualificationCode:'',...input});
  if(!data.qualificationCode)delete data.qualificationCode;
  return data;
};

const templateFields=record({
  serviceName:{max:160,required:true,check:value=>value.length>=2},
  time:{max:5,required:true,check:value=>/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)},
  location:required(120),weeklyDay:{max:1,check:value=>value===''||/^[0-6]$/.test(value)},
});
const serviceTemplate=(input:unknown) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('INDUSTRY_FIELDS_INVALID');
  const parsed=templateFields({weeklyDay:'',...input});
  if (!parsed.weeklyDay) delete parsed.weeklyDay;
  return parsed;
};

const reservationTime:Field={max:5,required:true,check:value=>/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)};

const recordVersion:Field={max:10,required:true,check:value=>/^[1-9]\d*$/.test(value)&&Number(value)<=2_147_483_647};

const contactChannel:Field={max:5,required:true,check:value=>value==='email'||value==='sms'};
const reviewDigest:Field={max:64,check:value=>value===''||/^[0-9a-f]{64}$/.test(value)};
const audienceCount:Field={max:3,check:value=>value===''||/^[1-9]\d{0,2}$/.test(value)};
const communicationDraftFields=record({team:required(90),channel:contactChannel,message:required(1200),
  audienceDigest:reviewDigest,audienceCount,serviceId:optionalId,
  serviceVersion:{...recordVersion,required:false,check:value=>!value||!!recordVersion.check?.(value)}});
const communicationDraft=(input:unknown)=>{
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('INDUSTRY_FIELDS_INVALID');
  const data=communicationDraftFields({serviceId:'',serviceVersion:'',...input});
  if(!!data.serviceId!==!!data.serviceVersion)throw new Error('INDUSTRY_FIELDS_INVALID');
  if(!data.serviceId){delete data.serviceId;delete data.serviceVersion;}
  return data;
};
const eventCapacity:Field={max:3,required:true,check:value=>/^[1-9]\d{0,2}$/.test(value)&&Number(value)<=200};
const smallGroupFields=record({leaderUserId:id,joinRequests:{max:3,required:true,check:value=>value==='on'||value==='off'}});
const smallGroup=(input:unknown)=>{
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('INDUSTRY_FIELDS_INVALID');
  return smallGroupFields({joinRequests:'off',...input});
};
const followupTimestamp:Field={max:24,check:value=>value===''||/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)};
const followupFields=record({serviceId:id,ownerUserId:id,team:required(90),due:day,task:required(450),
  acknowledgedAt:followupTimestamp,completedAt:followupTimestamp});
const followup=(input:unknown)=>{
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('INDUSTRY_FIELDS_INVALID');
  return followupFields({acknowledgedAt:'',completedAt:'',...input});
};
const newcomerStamp:Field={max:24,check:value=>value===''||/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)};
const newcomerFields=record({reference:{max:23,required:true,check:value=>/^VC-[A-Z0-9]{6,20}$/.test(value)},
  alias:{max:40,check:value=>value===''||/^[\p{L}][\p{L}\p{M} .'’-]{0,39}$/u.test(value)},
  visitDate:day,ownerUserId:id,due:day,contact:{max:12,required:true,check:value=>value==='not-recorded'||value==='opted-out'},
  acknowledgedAt:newcomerStamp,completedAt:newcomerStamp});
const newcomer=(input:unknown)=>{
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('INDUSTRY_FIELDS_INVALID');
  const data=input as Record<string,unknown>;
  if(typeof data.reference!=='string')throw new Error('INDUSTRY_FIELDS_INVALID');
  return newcomerFields({acknowledgedAt:'',completedAt:'',...data,reference:data.reference.trim().toUpperCase()});
};
const campusCode:Field={max:20,required:true,check:value=>/^[A-Z0-9][A-Z0-9_-]{1,19}$/.test(value)};
const timeZone:Field={max:60,required:true,check(value) {
  if(!/^[A-Za-z_]+(?:\/[A-Za-z0-9_+\-]+)+$/.test(value))return false;
  try{new Intl.DateTimeFormat('en-US',{timeZone:value}).format();return true;}catch{return false;}
}};
const optionalTime:Field={...reservationTime,required:false,check:value=>!value||!!reservationTime.check?.(value)};
const seriesVersionFields=record({seriesId:id,effectiveFrom:day,weeklyDay:{max:1,required:true,check:value=>/^[0-6]$/.test(value)},
  time:reservationTime,location:required(120),serviceName:required(160),durationMinutes});
const seriesVersion=(input:unknown)=>{
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('INDUSTRY_FIELDS_INVALID');
  const data=seriesVersionFields({durationMinutes:'',...input});
  if(!data.durationMinutes)delete data.durationMinutes;
  return data;
};
const resourceFields=record({code:{max:32,required:true,check:value=>/^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(value)},
  category:{max:9,required:true,check:value=>value==='room'||value==='equipment'},location:required(120),
  campusId:optionalId,campusTimeZone:{...timeZone,required:false,check:value=>!value||!!timeZone.check?.(value)}});
const churchResource=(input:unknown)=>{
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('INDUSTRY_FIELDS_INVALID');
  const data=resourceFields({campusId:'',campusTimeZone:'',...input});
  if(!data.campusId&&!data.campusTimeZone){delete data.campusId;delete data.campusTimeZone;}
  else if(!data.campusId||!data.campusTimeZone)throw new Error('INDUSTRY_FIELDS_INVALID');
  return data;
};
const optionalReservationDate:Field={...day,required:false,check:value=>!value||!!day.check?.(value)};
const reservationFields=record({resourceId:id,date:day,setupStart:reservationTime,useStart:reservationTime,
  useEnd:reservationTime,resetEnd:reservationTime,useDate:optionalReservationDate,useEndDate:optionalReservationDate,resetDate:optionalReservationDate,serviceId:optionalId,serviceVersion:{...recordVersion,required:false,check:value=>!value||!!recordVersion.check?.(value)}});
const churchReservation=(input:unknown)=>{
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('INDUSTRY_FIELDS_INVALID');
  const data=reservationFields({useDate:'',useEndDate:'',resetDate:'',serviceId:'',serviceVersion:'',...input});
  if(!!data.serviceId!==!!data.serviceVersion)throw new Error('INDUSTRY_FIELDS_INVALID');
  if(!data.serviceId){delete data.serviceId;delete data.serviceVersion;}
  for(const key of ['useDate','useEndDate','resetDate'])if(!data[key]||data[key]===data.date)delete data[key];
  return data;
};

const outageEpoch:Field={max:13,check:value=>value===''||/^\d{13}$/.test(value)};
const outageFields=record({resourceId:id,startDate:day,startTime:reservationTime,endDate:day,endTime:reservationTime,
  reason:{max:15,required:true,check:value=>['maintenance','safety-review','equipment-fault'].includes(value)},
  startEpoch:outageEpoch,endEpoch:outageEpoch,releasedEpoch:outageEpoch,
  conflictsAtCreate:{max:4,check:value=>value===''||/^(?:0|[1-9]\d{0,3})$/.test(value)}});
const resourceOutage=(input:unknown)=>{
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('INDUSTRY_FIELDS_INVALID');
  return outageFields({startEpoch:'',endEpoch:'',releasedEpoch:'',conflictsAtCreate:'',...input});
};

const cueFields=record({serviceId:id,time:{max:5,required:true,check:v=>/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v)},owner:required(120),instruction:required(450),durationMinutes:{max:3,check:v=>v===''||/^[1-9]\d{0,2}$/.test(v)&&Number(v)<=180}});
const serviceCue=(input:unknown)=>{if(!input||typeof input!=='object'||Array.isArray(input))throw Error('INDUSTRY_FIELDS_INVALID');const data=cueFields({durationMinutes:'',...input});if(!data.durationMinutes)delete data.durationMinutes;return data;};

export const churchContract = {
  church_resource_outage: {
    parse:resourceOutage,initial:'active',managerWriteOnly:true,parent:{kind:'church_resource',field:'resourceId'},
    transitions:{active:['released'],released:[]},
    validateState(next,current) {
      if(String(next.data.startDate)+'T'+String(next.data.startTime)>=String(next.data.endDate)+'T'+String(next.data.endTime))
        throw new Error('The outage end must be after the start.');
      if(!current&&(next.data.startEpoch||next.data.endEpoch||next.data.releasedEpoch||next.data.conflictsAtCreate))
        throw new Error('Outage time evidence is calculated by the campus clock.');
      if(current&&(current.status!=='active'||next.status!=='released'||
        Object.keys(next.data).some(key=>next.data[key]!==current.data[key])))
        throw new Error('The original outage evidence is immutable. Release it early instead of editing its schedule.');
    },
  },
  church_no_show_case: {
    parse:record({serviceId:id,serviceVersion:recordVersion,coverageId:id,coverageVersion:recordVersion,
      absentVolunteerId:id,reason:{max:15,required:true,check:value=>value==='not-arrived'||value==='unable-to-serve'},
      backupVolunteerId:optionalId}),
    initial:'reported',managerOnly:true,parent:{kind:'coverage',field:'coverageId'},
    transitions:{reported:['backup-assigned','dismissed'],'backup-assigned':[],dismissed:[]},
    validateState(next,current) {
      if(next.data.backupVolunteerId&&next.data.backupVolunteerId===next.data.absentVolunteerId)
        throw new Error('Select a distinct backup adult roster entry.');
      if(!current)return;
      if(current.status!=='reported')throw new Error('This no-show review is closed and its evidence is locked.');
      if(Object.keys(next.data).some(key=>key!=='backupVolunteerId'&&next.data[key]!==current.data[key]))
        throw new Error('The reported service, assignment, roster entry and reason are immutable.');
      const backupChanged=next.data.backupVolunteerId!==current.data.backupVolunteerId;
      if(next.status==='reported'&&!backupChanged)throw new Error('Choose a different backup candidate or review the case.');
      if(next.status!=='reported'&&backupChanged)throw new Error('Save and review the exact backup candidate before making a decision.');
      if(next.status==='backup-assigned'&&!next.data.backupVolunteerId)
        throw new Error('Select and review an eligible backup before approval.');
    },
  },
  volunteer_qualification: {
    parse:record({volunteerId:id,code:{...qualificationCode,required:true},from:day,through:day,
      proofRef:{max:28,required:true,check:value=>/^QF-[A-Z0-9]{6,25}$/.test(value)},
      adultAttestation:{max:8,required:true,check:value=>value==='verified'}}),
    initial:'verified',managerOnly:true,parent:{kind:'volunteer',field:'volunteerId'},
    transitions:{verified:['revoked'],revoked:[]},
    validateState(next,current) {
      const interval=Date.parse(String(next.data.through)+'T00:00:00Z')-Date.parse(String(next.data.from)+'T00:00:00Z');
      if(interval<0||interval>=366*86_400_000)throw new Error('Record a qualification for one through 366 inclusive dates.');
      if(current&&(current.status!=='verified'||next.status!=='revoked'||
        Object.keys(next.data).some(key=>next.data[key]!==current.data[key])))
        throw new Error('Qualification proof is locked. Revoke the recorded proof or add a distinct reviewed proof for renewal.');
    },
  },
  church_campus: {
    parse:record({code:campusCode,timeZone}),initial:'active',managerOnly:true,transitions:{active:['retired'],retired:[]},
    validateState(next,current) {
      if(current&&(current.status==='retired'||next.status!=='retired'||next.data.code!==current.data.code||next.data.timeZone!==current.data.timeZone))
        throw new Error('A campus code and time zone are permanent. Retire the campus to stop new planning.');
    },
  },
  church_service_series: {
    parse:record({campusId:id}),initial:'active',managerOnly:true,transitions:{active:['retired'],retired:[]},
    parent:{kind:'church_campus',field:'campusId'},
    validateState(next,current) {
      if(current&&(current.status==='retired'||next.status!=='retired'||next.data.campusId!==current.data.campusId))
        throw new Error('A series belongs to its original campus. Retire it to stop new planning.');
    },
  },
  church_series_version: {
    parse:seriesVersion,

    initial:'recorded',managerOnly:true,transitions:{recorded:[]},parent:{kind:'church_service_series',field:'seriesId'},
    validateState(_next,current) {
      if(current)throw new Error('A saved series version is locked. Add a future-effective version instead.');
    },
  },
  church_series_exception: {
    parse:record({seriesId:id,date:day,mode:{max:8,required:true,check:value=>value==='skip'||value==='override'},
      time:optionalTime,location:text(120)}),
    initial:'recorded',managerOnly:true,transitions:{recorded:['withdrawn'],withdrawn:[]},parent:{kind:'church_service_series',field:'seriesId'},
    validateState(next,current) {
      if(next.data.mode==='skip'?!!next.data.time||!!next.data.location:!next.data.time&&!next.data.location)
        throw new Error('Skip needs no replacement fields; override needs a new time or location.');
      if(current&&(current.status==='withdrawn'||next.status!=='withdrawn'||Object.keys(next.data).some(key=>next.data[key]!==current.data[key])))
        throw new Error('A one-date exception cannot be edited. Withdraw it and create a replacement.');
    },
  },
  church_newcomer_intake: {
    parse:newcomer,initial:'assigned',managerOnly:true,transitions:{assigned:[]},
    validateState(next,current){
      if(String(next.data.due)<String(next.data.visitDate))throw new Error('The internal follow-up due date cannot precede the intake date.');
      if(!current&&(next.data.acknowledgedAt||next.data.completedAt))throw new Error('Only the exact owner can add follow-up action evidence.');
      if(current&&(next.status!==current.status||current.data.contact!=='not-recorded'||next.data.contact!=='opted-out'||
        Object.keys(next.data).some(key=>key!=='contact'&&next.data[key]!==current.data[key])))
        throw new Error('Archived intake evidence is locked. Managers may record an explicit one-way opt-out.');
    },
  },
  church_service_followup: {
    parse:followup,
    initial:'assigned',managerOnly:true,parent:{kind:'service',field:'serviceId'},transitions:{assigned:[]},
    validateState(next,current) {
      if(current)throw new Error('Assigned follow-ups are preserved. Only the exact owner can acknowledge and complete one.');
      if(next.data.acknowledgedAt||next.data.completedAt)throw new Error('Only an exact owner action can produce acknowledgement or completion evidence.');
    },
  },
  church_small_group: {
    parse:smallGroup,initial:'active',managerOnly:true,transitions:{active:['retired'],retired:[]},
    validateState(next,current) {
      if(current?.status==='retired')throw new Error('Retired groups are locked.');
      if(current&&next.data.leaderUserId!==current.data.leaderUserId)
        throw new Error('Use a separate coordinator review before reassigning a group leader.');
    },
  },
  church_small_group_member: {
    parse:record({groupId:id,volunteerId:id}),initial:'assigned',managerOnly:true,
    transitions:{assigned:['removed'],removed:[]},parent:{kind:'church_small_group',field:'groupId'},
    validateState(next,current) {
      if(current&&(current.status==='removed'||next.status!=='removed'||
        next.data.groupId!==current.data.groupId||next.data.volunteerId!==current.data.volunteerId))
        throw new Error('Group membership changes must remove the exact existing assignment.');
    },
  },
  church_group_meeting: {
    parse:record({groupId:id,date:day,time:reservationTime}),initial:'planned',managerOnly:true,
    parent:{kind:'church_small_group',field:'groupId'},transitions:{planned:[]},
    validateState(_next,current) {
      if(current)throw new Error('Use the scoped leader workspace to close this meeting. Dated meeting records are locked.');
    },
  },
  church_free_event: {
    parse:record({date:day,time:reservationTime,location:required(120),capacity:eventCapacity}),
    initial:'draft',managerOnly:true,transitions:{draft:['open','closed'],open:['closed'],closed:[]},
    validateState(next,current) {
      if(current?.status==='closed')throw new Error('A closed event is locked.');
      if(current?.status==='draft'&&next.status==='open'&&Object.keys(next.data).some(key=>next.data[key]!==current.data[key]))
        throw new Error('Save the changed private event before opening registration.');
      if(current?.status==='open'&&(next.status!=='closed'||Object.keys(next.data).some(key=>next.data[key]!==current.data[key])))
        throw new Error('Published event dates and capacity are locked. Close registration explicitly.');
    },
  },
  volunteer_consent: {
    parse:record({volunteerId:id,channel:contactChannel,attestation:{max:8,required:true,check:value=>value==='explicit'}}),initial:'opted_in',managerOnly:true,
    transitions:{opted_in:['withdrawn'],withdrawn:[]},parent:{kind:'volunteer',field:'volunteerId'},
    validateState(next,current) {
      if(current&&(current.status==='withdrawn'||next.status!=='withdrawn'||next.data.volunteerId!==current.data.volunteerId||next.data.channel!==current.data.channel))
        throw new Error('Consent cannot be edited. Withdraw the current record; document new explicit opt-in separately.');
    },
  },
  communication_draft: {
    parse:communicationDraft,
    initial:'draft',managerOnly:true,transitions:{draft:['reviewed','cancelled'],reviewed:[],cancelled:[]},
    validateState(next,current) {
      if(current&&current.status!=='draft')throw new Error('This communication review is locked. Start a new draft.');
      const reviewed=next.status==='reviewed', hasEvidence=!!next.data.audienceDigest&&!!next.data.audienceCount;
      if(reviewed?!hasEvidence:!!next.data.audienceDigest||!!next.data.audienceCount)
        throw new Error('Review evidence is required only when locking a verified audience.');
      if(reviewed&&current&&['team','channel','message','serviceId','serviceVersion'].some(key=>current.data[key]!==next.data[key]))
        throw new Error('Save and review the changed draft before locking it.');
    },
  },
  volunteer_attendance: {
    parse:record({serviceId:id,coverageId:id,volunteerId:id,serviceDate:day,serviceVersion:recordVersion,coverageVersion:recordVersion}),
    initial:'checked_in',managerOnly:true,parent:{kind:'coverage',field:'coverageId'},transitions:{checked_in:[]},
    validateState(_next,current) {
      if(current)throw new Error('Attendance receipts are locked and cannot be overwritten.');
    },
  },
  service_blocker: {
    parse:record({serviceId:id,owner:required(90),due:day,detail:required(450),decision:text(450)}),
    initial:'open',parent:{kind:'service',field:'serviceId'},
    transitions:{open:['resolved','exception'],resolved:[],exception:[]},
    validateState(next,current) {
      const {serviceId,owner,due,detail,decision}=next.data;
      if(current&&current.status!=='open')throw new Error('This readiness decision is locked.');
      if(current&&serviceId!==current.data.serviceId)throw new Error('A blocker cannot move to a different service.');
      if(next.status==='open'?!!decision:!decision)throw new Error('Record a decision note only when resolving or signing an exception.');
      if(current&&next.status!=='open'&&(owner!==current.data.owner||due!==current.data.due||detail!==current.data.detail))
        throw new Error('Review the latest blocker before recording its decision.');
    },
  },
  service_after_action: {
    parse:record({serviceId:id,summary:required(800),followUp:text(450)}),
    initial:'recorded',managerWriteOnly:true,parent:{kind:'service',field:'serviceId'},transitions:{recorded:[]},
    validateState(_next,current) {
      if(current)throw new Error('A saved after-action record is locked. Add a separate follow-up record.');
    },
  },
  church_resource: {
    parse:churchResource,
    initial:'active',managerWriteOnly:true,transitions:{active:['retired'],retired:[]},
    validateState(next,current) {
      if(current?.status==='retired')throw new Error('A retired resource cannot be changed.');
      if(current&&['code','category','campusId','campusTimeZone'].some(key=>next.data[key]!==current.data[key]))
        throw new Error('The resource code, category and campus clock are permanent.');
    },
  },
  resource_reservation: {
    parse:churchReservation,
    initial:'requested',parent:{kind:'church_resource',field:'resourceId'},
    transitions:{requested:['approved','rejected','cancelled'],approved:['completed','cancelled'],
      rejected:[],cancelled:[],completed:[]},
    validateState(next,current) {
      const {date,setupStart,useStart,useEnd,resetEnd}=next.data;
      const setup=String(date)+'T'+String(setupStart),use=String(next.data.useDate||date)+'T'+String(useStart);
      const finish=String(next.data.useEndDate||date)+'T'+String(useEnd),reset=String(next.data.resetDate||date)+'T'+String(resetEnd);
      if(setup>use||use>=finish||finish>reset)
        throw new Error('Enter an ordered setup, use and reset window. A legacy request must stay on the same day.');
      if(current&&!['requested','approved'].includes(current.status))
        throw new Error('This reservation is closed.');
      if(current&&[...new Set([...Object.keys(next.data),...Object.keys(current.data)])].some(key=>next.data[key]!==current.data[key]))
        throw new Error('The requested resource, service link or window cannot be changed. Submit a new request.');
      if(current&&next.status===current.status)throw new Error('Choose a different reservation stage to save a decision.');
    },
  },
  coverage_substitution: {
    parse:record({coverageId:id,replacementVolunteerId:id,coverageVersion:{
      max:10,required:true,check:value=>/^[1-9]\d*$/.test(value)&&Number(value)<=2_147_483_647,
    }}),
    initial:'pending',parent:{kind:'coverage',field:'coverageId'},
    transitions:{pending:['approved','rejected'],approved:[],rejected:[]},
    validateState(next,current) {
      if(!current)return;
      if(current.status!=='pending')throw new Error('This substitution has already been reviewed.');
      if(Object.keys(next.data).some(key=>next.data[key]!==current.data[key]))
        throw new Error('The requested replacement and coverage version cannot be changed.');
      if(next.status==='pending')throw new Error('Approve or reject the pending request.');
    },
  },
  volunteer_blackout: {
    parse: record({ volunteerId:id, from:day, through:day }),
    initial:'blocked', managerWriteOnly:true, parent:{kind:'volunteer',field:'volunteerId'},
    transitions:{blocked:['withdrawn'],withdrawn:[]},
    validateState(next,current) {
      if(current?.status==='withdrawn')throw new Error('A withdrawn date block cannot be changed.');
      const from=Date.parse(String(next.data.from)+'T00:00:00Z');
      const through=Date.parse(String(next.data.through)+'T00:00:00Z');
      if(through<from)throw new Error('The last unavailable date cannot be before the first.');
      if((through-from)/86_400_000>=366)throw new Error('Choose at most 366 unavailable dates per entry.');
    },
  },
  service_template: {
    parse: serviceTemplate,
    initial: 'active', managerWriteOnly: true,
    transitions: { active: ['retired'], retired: [] },
    validateState(_next, current) {
      if (current?.status === 'retired') throw new Error('A retired service template cannot be changed. Create a new template instead.');
    },
  },
  service_cue: {
    parse: serviceCue,
    initial:'waiting', parent:{kind:'service',field:'serviceId'}, transitions:{waiting:['done'],done:['waiting'],skipped:[]},
    validateState(next,current) {
      if(current?.status==='skipped'||next.status==='skipped')throw new Error('Reviewed skipped cue evidence is locked. Add a separate new cue if needed.');
    },
  },
  service: {
    parse: service, initial: 'planned',
    transitions: { planned: ['completed', 'cancelled'], completed: [], cancelled: [] },
  },
  volunteer: {
    parse: volunteer, initial: 'active',
    transitions: { active: ['inactive'], inactive: ['active'] },
  },
  coverage: {
    parse: coverage, initial: 'open', parent: { kind: 'service', field: 'serviceId' },
    transitions: { open: ['assigned'], assigned: ['confirmed', 'open'], confirmed: ['open', 'assigned'] },
    validateState({ status, data }, current) {
      if(current&&current.status!=='open'&&(current.data.qualificationCode||'')!==(data.qualificationCode||''))
        throw new Error('Open the role before changing its qualification requirement.');
      if ((status === 'open') !== !data.assignment) throw new Error('Open roles cannot have an assignee. Assign a volunteer before confirming coverage.');
      const changed = current && (data.assignment !== current.data.assignment || (data.volunteerId || '') !== (current.data.volunteerId || ''));
      if (status === 'open' && data.volunteerId) throw new Error('An open role cannot retain a roster assignment.');
      if (current && status === 'confirmed' && changed) throw new Error('Save the replacement assignment before recording its confirmation.');
      if (current?.status === 'confirmed' && status === 'assigned' && !changed) throw new Error('Choose a different volunteer for the substitution.');
    },
  },
} satisfies Record<string, Contract>;
