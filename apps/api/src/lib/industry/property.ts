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
  const keys=['unitId','category','priority','description','dueDate','assignee','scheduledDate','resolution','reviewNote'];
  const assetLinked=!!raw&&typeof raw==='object'&&(Object.hasOwn(raw,'assetId')||Object.hasOwn(raw,'assetVersion')||Object.hasOwn(raw,'assetReviewConfirmed'));
  const r = strict(raw,assetLinked?[...keys,'assetId','assetVersion','assetReviewConfirmed']:keys);
  const priority = required(r.priority,20);
  const category = required(r.category,24);
  if (!['urgent','standard','planned'].includes(priority) ||
      !['plumbing','electrical','exterior','grounds','common_area','other'].includes(category)) throw new Error('PROPERTY_TRIAGE_INVALID');
  const data:Data={
    unitId:required(r.unitId,36), category, priority,
    description:required(r.description,2000), dueDate:date(r.dueDate),
    assignee:optional(r.assignee,120),
    scheduledDate:r.scheduledDate === null ? null : date(r.scheduledDate),
    resolution:optional(r.resolution,2000),
    reviewNote:optional(r.reviewNote,1000),
  };
  if(assetLinked){
    const assetId=required(r.assetId,36);
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(assetId)||
      typeof r.assetVersion!=='number'||!Number.isSafeInteger(r.assetVersion)||r.assetVersion<1||r.assetReviewConfirmed!==true)throw new Error('PROPERTY_ASSET_INVALID');
    data.assetId=assetId;data.assetVersion=r.assetVersion;data.assetReviewConfirmed=true;
  }
  return data;
}
function validateRequest(next:Stage, current?:Stage) {
  if (current && current.data.unitId !== next.data.unitId) throw new Error('An existing order cannot be moved to another unit.');
  if(current&&((current.data.assetId??null)!==(next.data.assetId??null)||(current.data.assetVersion??null)!==(next.data.assetVersion??null)))
    throw new Error('The original asset association cannot be replaced or added to an existing work order.');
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
  property_asset: {
    initial:'active',managerOnly:true,managerWriteOnly:true,transitions:{active:['retired'],retired:[]},
    parent:{kind:'unit',field:'unitId'},
    parse(raw:unknown):Data{
      const row=strict(raw,['unitId','assetTag','locationKind','locationDetail','category','manufacturer','model','serialNumber','installedOn','condition','conditionNote','retiredReason','sourceConfirmed']);
      const tag=required(row.assetTag,64).toUpperCase(),locationKind=required(row.locationKind,20),category=required(row.category,24);
      const condition=required(row.condition,20);
      if(!/^[A-Z0-9][A-Z0-9 ._#/-]{1,63}$/.test(tag)||!['unit','common_area'].includes(locationKind)||
         !['plumbing','electrical','exterior','grounds','common_area','other'].includes(category)||
         !['good','attention','out_of_service','unknown'].includes(condition)||row.sourceConfirmed!==true)throw new Error('PROPERTY_ASSET_INVALID');
      return {unitId:required(row.unitId,36),assetTag:tag,locationKind,locationDetail:required(row.locationDetail,160),
        category,manufacturer:optional(row.manufacturer,100),model:optional(row.model,100),serialNumber:optional(row.serialNumber,120),
        installedOn:row.installedOn===null?null:date(row.installedOn),condition,conditionNote:optional(row.conditionNote,1000),
        retiredReason:optional(row.retiredReason,500),sourceConfirmed:true};
    },
    validateState(next:Stage,current?:Stage){
      if(current&&['unitId','assetTag','locationKind'].some(key=>next.data[key]!==current.data[key]))
        throw new Error('Keep the original asset tag and location identity. Register a replacement rather than rewriting it.');
      if(current?.status==='retired'&&Object.keys(next.data).some(key=>next.data[key]!==current.data[key]))
        throw new Error('Retired asset details cannot be changed.');
      if(next.status==='retired'){
        if(typeof next.data.retiredReason!=='string'||next.data.retiredReason.length<8)
          throw new Error('Record why this asset is retired.');
      }else if(next.data.retiredReason!==null)throw new Error('A retirement reason belongs only to a retired asset.');
    },
  },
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
