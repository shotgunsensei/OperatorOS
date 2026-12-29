import {canonicalPetHomeworkVideo} from './pet-homework-policy.js';
import {normalizePetClassZone,resolvePetOccurrence} from './pet-class-calendar.js';

type Scalar = string | number | boolean | null;
type Data = Record<string, Scalar>;

function exact(raw: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('PET_RECORD_INVALID');
  const row = raw as Record<string, unknown>;
  if (Object.keys(row).length !== keys.length || !keys.every(key => Object.hasOwn(row, key))) throw new Error('PET_RECORD_INVALID');
  return row;
}
function string(value: unknown, max: number, required = true) {
  if (typeof value !== 'string' || value.trim().length > max || (required && !value.trim())) throw new Error('PET_TEXT_INVALID');
  return value.trim();
}
function id(value: unknown) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)) throw new Error('PET_LINK_INVALID');
  return value;
}
function date(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('PET_DATE_INVALID');
  const d = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== value) throw new Error('PET_DATE_INVALID');
  return value;
}
function time(value: unknown) {
  if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new Error('PET_TIME_INVALID');
  return value;
}
function duration(value: unknown) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 5 || value > 480) throw new Error('PET_DURATION_INVALID');
  return value;
}

function visitService(value:unknown){
  if(value!=='training'&&value!=='walking'&&value!=='in_home')throw new Error('PET_PACKAGE_SERVICE_INVALID');
  return value;
}

const visitClock=['actualArrivedAt','actualCompletedAt','actualArrivalWorkerId','actualCompletionWorkerId'] as const;
function actualTime(value:unknown){
  const stamp=string(value,24);
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(stamp)||!Number.isFinite(Date.parse(stamp))||
    new Date(stamp).toISOString()!==stamp)throw new Error('PET_VISIT_TIME_INVALID');
  return stamp;
}
const careFields=['careWater','careActivity','careCondition','shareCareChecklist'] as const;
const careReceipt=['careRecordedAt','careRecordedBy'] as const;
const returnFields=['returnPet','returnEntry','returnEquipment','returnFollowup'] as const;
const returnReceipt=['returnRecordedAt','returnRecordedBy'] as const;
function returnValues(raw:Record<string,unknown>):Data{
  const {returnPet,returnEntry,returnEquipment}=raw;
  if(typeof returnPet!=='string'||typeof returnEntry!=='string'||typeof returnEquipment!=='string'||!['returned_as_instructed','handed_to_authorized_person','not_verified'].includes(returnPet)||!['secured_as_instructed','not_applicable','not_verified'].includes(returnEntry)||!['returned_as_instructed','not_applicable','not_verified'].includes(returnEquipment))throw new Error('PET_RETURN_OBSERVATION_INVALID');
  const followup=string(raw.returnFollowup,300,false);
  if([returnPet,returnEntry,returnEquipment].includes('not_verified')?!followup:!!followup)throw new Error('PET_RETURN_FOLLOWUP_INVALID');
  return {returnPet:String(returnPet),returnEntry:String(returnEntry),returnEquipment:String(returnEquipment),returnFollowup:followup};
}
function careValues(raw:Record<string,unknown>):Data{
  if(raw.careWater!=='offered'&&raw.careWater!=='not_needed'&&raw.careWater!=='needs_followup' ||
    raw.careActivity!=='completed'&&raw.careActivity!=='adapted'&&raw.careActivity!=='not_applicable' ||
    raw.careCondition!=='settled'&&raw.careCondition!=='needs_followup'&&raw.careCondition!=='not_observed' ||
    typeof raw.shareCareChecklist!=='boolean')throw new Error('PET_CARE_CHECKLIST_INVALID');
  return {careWater:raw.careWater,careActivity:raw.careActivity,careCondition:raw.careCondition,shareCareChecklist:raw.shareCareChecklist};
}
const homeworkFields=['homeworkLabelSnapshot','homeworkRevisionSnapshot','homeworkInstructionsSnapshot','homeworkVideoSnapshot'] as const;
function homeworkRevision(value:unknown){
  if(typeof value!=='number'||!Number.isInteger(value)||value<1||value>1000000)throw new Error('PET_HOMEWORK_REVISION_INVALID');
  return value;
}
function homeworkVideo(value:unknown){
  const normalized=canonicalPetHomeworkVideo(string(value,100,false));
  if(normalized===null)throw new Error('PET_HOMEWORK_VIDEO_INVALID');
  return normalized;
}

export const petContract = {
  reminder_template: {
    managerOnly:true,initial:'approved',transitions:{approved:[]},
    parse(raw:unknown):Data{
      const r=exact(raw,['channel','revision','body']);
      if(r.channel!=='email'&&r.channel!=='sms')throw new Error('PET_REMINDER_CHANNEL_INVALID');
      if(typeof r.revision!=='number'||!Number.isInteger(r.revision)||r.revision<1||r.revision>1000000)
        throw new Error('PET_REMINDER_REVISION_INVALID');
      const body=string(r.body,r.channel==='sms'?320:1000);
      const rest=body.replace(/\{\{(?:pet|date|time)\}\}/g,'');
      if(/[{}]/.test(rest))throw new Error('PET_REMINDER_TOKEN_INVALID');
      return {channel:r.channel,revision:r.revision,body};
    },
    validateState(_next:unknown,current?:unknown){
      if(current)throw new Error('Approved reminder wording is immutable. Publish another version instead.');
    },
  },
  reminder_preference: {
    managerOnly:true,initial:'recorded',transitions:{recorded:[]},
    parent:{kind:'household',field:'householdId'},
    parse(raw:unknown):Data{
      const hasRevision=raw!==null&&typeof raw==='object'&&Object.hasOwn(raw,'preferenceRevision');
      const r=exact(raw,['householdId','channel','preference','source',...(hasRevision?['preferenceRevision']:[])]);
      if(hasRevision&&(typeof r.preferenceRevision!=='number'||!Number.isSafeInteger(r.preferenceRevision)||
        r.preferenceRevision<1||r.preferenceRevision>1000000))throw new Error('PET_REMINDER_PREFERENCE_REVISION_INVALID');
      if(r.channel!=='email'&&r.channel!=='sms')throw new Error('PET_REMINDER_CHANNEL_INVALID');
      if(r.preference!=='allowed'&&r.preference!=='declined'&&r.preference!=='unknown')throw new Error('PET_REMINDER_PREFERENCE_INVALID');
      const source=r.source;
      if((source!=='not_confirmed'&&source!=='in_person'&&source!=='written_record')||
        ((r.preference==='unknown')!==(source==='not_confirmed')))
        throw new Error('PET_REMINDER_PREFERENCE_SOURCE_INVALID');
      return {householdId:id(r.householdId),channel:r.channel,preference:r.preference,source,...(hasRevision?{preferenceRevision:r.preferenceRevision as number}:{})};
    },
    validateState(_next:unknown,current?:unknown){
      if(current)throw new Error('Recorded contact preferences are permanent. Record a new decision instead.');
    },
  },
  reminder_review: {
    managerOnly:true,initial:'recorded',transitions:{recorded:[]},
    parent:{kind:'service_booking',field:'visitId'},
    parse(raw:unknown):Data{
      const receipt=['channel','templateRevision','visitVersion','preferenceId','decision','preview','visitDate','visitTime'];
      const recorded=raw!==null&&typeof raw==='object'&&receipt.some(key=>Object.hasOwn(raw,key));
      const r=exact(raw,['visitId','templateId',...(recorded?receipt:[])]);
      const data:Data={visitId:id(r.visitId),templateId:id(r.templateId)};
      if(recorded){
        if(r.channel!=='email'&&r.channel!=='sms'||!['reviewed_no_send','excluded_not_booked','excluded_opt_out','excluded_no_preference'].includes(String(r.decision))||
          typeof r.templateRevision!=='number'||!Number.isInteger(r.templateRevision)||r.templateRevision<1||
          typeof r.visitVersion!=='number'||!Number.isInteger(r.visitVersion)||r.visitVersion<1)throw new Error('PET_REMINDER_REVIEW_INVALID');
        Object.assign(data,{channel:r.channel,templateRevision:r.templateRevision,visitVersion:r.visitVersion,
          preferenceId:r.preferenceId===null?null:id(r.preferenceId),decision:r.decision as string,
          preview:string(r.preview,1500,false),visitDate:date(r.visitDate),visitTime:time(r.visitTime)});
      }
      return data;
    },
    validateState(_next:unknown,current?:unknown){
      if(current)throw new Error('Recorded reviews cannot be edited. Review the current visit or preference again.');
    },
  },
  visit_invoice: {
    managerOnly:true, initial:'draft', transitions:{draft:['approved','voided'],approved:[],voided:[]},
    parent:{kind:'service_booking',field:'visitId'},
    parse(raw:unknown):Data{
      const server=['invoiceRevision','subtotalCents','totalCents','petName','visitDate'];
      const approval=['approvedAt','approvedBy'];
      const present=(fields:string[])=>!!raw&&typeof raw==='object'&&fields.some(key=>Object.hasOwn(raw,key));
      const r=exact(raw,['visitId','lineLabel','quantity','unitCents','discountCents',...(present(server)?server:[]),
        ...(present(approval)?approval:[])]);
      function integer(value:unknown,max:number,min=0){
        if(typeof value!=='number'||!Number.isSafeInteger(value)||value<min||value>max)throw new Error('PET_INVOICE_AMOUNT_INVALID');
        return value;
      }
      const label=string(r.lineLabel,120);
      if(/[\x00-\x1f\x7f]/.test(label))throw new Error('PET_INVOICE_LABEL_INVALID');
      const quantity=integer(r.quantity,20,1),unitCents=integer(r.unitCents,1000000,1),discountCents=integer(r.discountCents,20000000);
      if(unitCents*quantity<=discountCents)throw new Error('PET_INVOICE_DISCOUNT_INVALID');
      const data:Data={visitId:id(r.visitId),lineLabel:label,quantity,unitCents,discountCents};
      if(present(server))Object.assign(data,{invoiceRevision:integer(r.invoiceRevision,1000000,1),
        subtotalCents:integer(r.subtotalCents,20000000,1),totalCents:integer(r.totalCents,20000000,1),
        petName:string(r.petName,160),visitDate:date(r.visitDate)});
      if(present(approval))Object.assign(data,{approvedAt:string(r.approvedAt,32),approvedBy:id(r.approvedBy)});
      return data;
    },
    validateState(next:{status:string;data:Data}, current?:{status:string;data:Data}){
      if(current&&(current.status!=='draft'||!['approved','voided'].includes(next.status)))
        throw new Error('Retain this draft; void and replace it to correct the review.');
      if(current&&['visitId','lineLabel','quantity','unitCents','discountCents'].some(k=>current.data[k]!==next.data[k]))
        throw new Error('Invoice figures cannot be edited. Void and create another draft.');
    },
  },
  visit_invoice_evidence:{
    managerOnly:true,initial:'recorded',transitions:{recorded:[]},
    parent:{kind:'visit_invoice',field:'invoiceId'},
    parse(raw:unknown):Data{
      const r=exact(raw,['invoiceId','invoiceVersion','event','amountCents','externalDate','externalReference','sourcePaymentId','externalEvidenceVerified']);
      if(r.externalEvidenceVerified!==true||(r.event!=='payment'&&r.event!=='refund'&&r.event!=='reversal')||
        (r.event==='payment')!==(r.sourcePaymentId===null)||typeof r.amountCents!=='number'||!Number.isSafeInteger(r.amountCents)||
        r.amountCents<1||r.amountCents>20000000||typeof r.externalReference!=='string'||!/^([A-Za-z][A-Za-z0-9_-]{5,39})$/.test(r.externalReference))
        throw new Error('PET_INVOICE_EVIDENCE_INVALID');
      return {invoiceId:id(r.invoiceId),invoiceVersion:homeworkRevision(r.invoiceVersion),event:r.event,amountCents:r.amountCents,
        externalDate:date(r.externalDate),externalReference:r.externalReference,sourcePaymentId:r.sourcePaymentId===null?null:id(r.sourcePaymentId),
        externalEvidenceVerified:true};
    },
    validateState(_next:{status:string;data:Data},current?:{status:string;data:Data}){
      if(current)throw new Error('Recorded external evidence cannot be changed.');
    },
  },
  homework_handoff: {
    managerOnly:true,initial:'draft',transitions:{draft:['acknowledged','voided'],acknowledged:['withdrawn'],voided:[],withdrawn:[]},
    parent:{kind:'service_booking',field:'visitId'},
    parse(raw:unknown):Data{
      const snapshot=['reviewRevision','visitVersion','petLabel','visitDate','homeworkEditionId','homeworkRevision','homeworkLabel',
        'practiceInstructions','publicVideo'];
      const approved=['acknowledgedBy','acknowledgedAt'],withdrawn=['withdrawnBy','withdrawnAt'];
      const present=(keys:string[])=>raw!==null&&typeof raw==='object'&&keys.some(key=>Object.hasOwn(raw,key));
      const hasSnapshot=present(snapshot),hasApproval=present(approved),hasWithdrawal=present(withdrawn);
      const hasReason=present(['withdrawalReason']);
      const r=exact(raw,['visitId',...(hasSnapshot?snapshot:[]),...(hasApproval?approved:[]),...(hasWithdrawal?withdrawn:[]),
        ...(hasReason?['withdrawalReason']:[])]);
      const data:Data={visitId:id(r.visitId)};
      if(hasSnapshot)Object.assign(data,{reviewRevision:homeworkRevision(r.reviewRevision),visitVersion:homeworkRevision(r.visitVersion),
        petLabel:string(r.petLabel,160),visitDate:date(r.visitDate),homeworkEditionId:id(r.homeworkEditionId),
        homeworkRevision:homeworkRevision(r.homeworkRevision),homeworkLabel:string(r.homeworkLabel,100),
        practiceInstructions:string(r.practiceInstructions,2000),publicVideo:homeworkVideo(r.publicVideo)});
      if(hasApproval)Object.assign(data,{acknowledgedBy:id(r.acknowledgedBy),acknowledgedAt:string(r.acknowledgedAt,32)});
      if(hasWithdrawal)Object.assign(data,{withdrawnBy:id(r.withdrawnBy),withdrawnAt:string(r.withdrawnAt,32)});
      if(hasReason){
        if(r.withdrawalReason!=='needs_review'&&r.withdrawalReason!=='record_error')throw new Error('PET_HANDOFF_REASON_INVALID');
        data.withdrawalReason=r.withdrawalReason;
      }
      return data;
    },
    validateState(next:{status:string;data:Data},current?:{status:string;data:Data}){
      if(current&&(current.status===next.status||Object.keys(current.data).some(key=>next.data[key]!==current.data[key])))
        throw new Error('The original handoff review is locked.');
      if(next.status==='withdrawn'?!next.data.withdrawalReason:next.data.withdrawalReason!==undefined)
        throw new Error('Record the reason only when withdrawing an acknowledged review.');
    },
  },
  homework_correction:{
    managerOnly:true,initial:'recorded',transitions:{recorded:[]},
    parent:{kind:'service_booking',field:'visitId'},
    parse(raw:unknown):Data{
      const r=exact(raw,['visitId','visitVersion','handoffId','handoffVersion','editionId','editionVersion','reason','managerVerified']);
      if(r.managerVerified!==true||r.reason!=='incorrect_practice')throw new Error('PET_PRACTICE_CORRECTION_INVALID');
      return {visitId:id(r.visitId),visitVersion:homeworkRevision(r.visitVersion),handoffId:id(r.handoffId),
        handoffVersion:homeworkRevision(r.handoffVersion),editionId:id(r.editionId),editionVersion:homeworkRevision(r.editionVersion),
        reason:r.reason,managerVerified:true};
    },
    validateState(_next:{status:string;data:Data},current?:{status:string;data:Data}){
      if(current)throw new Error('Recorded practice corrections cannot be changed.');
    },
  },
  homework_edition: {
    managerWriteOnly:true,initial:'approved',transitions:{approved:['retired'],retired:[]},
    parse(raw:unknown):Data{
      const r=exact(raw,['topic','label','revision','instructions','video']);
      const topic=string(r.topic,50).toLowerCase();
      if(!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(topic))throw new Error('PET_HOMEWORK_TOPIC_INVALID');
      return {topic,label:string(r.label,100),revision:homeworkRevision(r.revision),
        instructions:string(r.instructions,2000),video:homeworkVideo(r.video)};
    },
    validateState(next:{status:string;data:Data},current?:{status:string;data:Data}){
      if(current&&(current.status!=='approved'||next.status!=='retired'||
        Object.keys(current.data).some(key=>current.data[key]!==next.data[key])))
        throw new Error('Approved homework content is immutable. Publish another edition to change it.');
    },
  },
  waiver_edition: {
    managerOnly:true, initial:'published', transitions:{published:[]},
    parse(raw:unknown):Data {
      const r=exact(raw,['revision','terms']);
      if(typeof r.revision!=='number'||!Number.isSafeInteger(r.revision)||r.revision<1)throw new Error('PET_WAIVER_REVISION_INVALID');
      return {revision:r.revision,terms:string(r.terms,6000)};
    },
    validateState(_next:unknown,current?:unknown){
      if(current)throw new Error('Published waiver editions cannot be changed.');
    },
  },
  household_intake: {
    managerOnly:true, initial:'pending', transitions:{pending:['acknowledged','voided'],acknowledged:[],voided:[]},
    parent:{kind:'household',field:'householdId'},
    parse(raw:unknown):Data {
      const fields=['householdId','waiverId','petIds','service','contactName','contactPhone','privateNote'];
      const receipt=['acknowledger','ackSource','ackReference','ackActorId','ackAt'];
      const linked=['supersedesIntakeId','supersedesIntakeVersion'];
      const has=(keys:string[])=>!!raw&&typeof raw==='object'&&keys.some(k=>Object.hasOwn(raw,k));
      const r=exact(raw,[...fields,...(has(receipt.slice(0,3))?receipt.slice(0,3):[]),...(has(receipt.slice(3))?receipt.slice(3):[]),...(has(linked)?linked:[])]);
      if(typeof r.petIds!=='string'||r.petIds.length>470)throw new Error('PET_INTAKE_PETS_INVALID');
      const pets:unknown=JSON.parse(r.petIds);
      if(!Array.isArray(pets)||!pets.length||pets.length>12)throw new Error('PET_INTAKE_PETS_INVALID');
      const petIds=pets.map(id).map(v=>v.toLowerCase()).sort();
      if(new Set(petIds).size!==petIds.length)throw new Error('PET_INTAKE_PETS_INVALID');
      if(r.service!=='training'&&r.service!=='classes'&&r.service!=='in_home')throw new Error('PET_INTAKE_SERVICE_INVALID');
      const contactPhone=string(r.contactPhone,32);
      if(!/^[+0-9() .-]+$/.test(contactPhone)||contactPhone.replace(/[^0-9]/g,'').length<7)throw new Error('PET_INTAKE_CONTACT_INVALID');
      const data:Data={householdId:id(r.householdId),waiverId:id(r.waiverId),petIds:JSON.stringify(petIds),service:r.service,
        contactName:string(r.contactName,100),contactPhone,privateNote:string(r.privateNote,500,false)};
      if(has(linked)){
        if(typeof r.supersedesIntakeVersion!=='number'||!Number.isSafeInteger(r.supersedesIntakeVersion)||
          r.supersedesIntakeVersion<1||r.supersedesIntakeVersion>2147483646)throw new Error('PET_INTAKE_SOURCE_VERSION_INVALID');
        Object.assign(data,{supersedesIntakeId:id(r.supersedesIntakeId),supersedesIntakeVersion:r.supersedesIntakeVersion});
      }
      if(has(receipt.slice(0,3))){
        if(r.ackSource!=='in_person'&&r.ackSource!=='written_record')throw new Error('PET_INTAKE_ACK_SOURCE_INVALID');
        Object.assign(data,{acknowledger:string(r.acknowledger,100),ackSource:r.ackSource,ackReference:string(r.ackReference,240)});
      }
      if(has(receipt.slice(3)))Object.assign(data,{ackActorId:id(r.ackActorId),ackAt:string(r.ackAt,32)});
      return data;
    },
    validateState(next:{status:string;data:Data},current?:{status:string;data:Data}){
      if(current&&(current.status!=='pending'||!['acknowledged','voided'].includes(next.status)))throw new Error('Recorded intake cannot be edited.');
      if(current&&['householdId','waiverId','petIds','service','contactName','contactPhone','privateNote',
        'supersedesIntakeId','supersedesIntakeVersion'].some(key=>current.data[key]!==next.data[key]))
        throw new Error('Original intake details cannot be changed.');
      if((next.status==='acknowledged')!==Boolean(next.data.acknowledger))throw new Error('Record acknowledgement only when confirming intake.');
    },
  },
  visit_package: {
    managerWriteOnly: true, initial: 'issued', transitions: { issued: [] },
    parent: { kind: 'pet_profile', field: 'petId' },
    parse(raw: unknown): Data {
      const policy=['serviceType','validFrom','validThrough'];
      const hasPolicy=raw!==null&&typeof raw==='object'&&policy.some(key=>Object.hasOwn(raw,key));
      const r = exact(raw, ['petId','credits','noShowPolicy',...(hasPolicy?policy:[])]);
      const dates=hasPolicy?{serviceType:visitService(r.serviceType),validFrom:date(r.validFrom),validThrough:date(r.validThrough)}:null;
      if(dates&&dates.validFrom>dates.validThrough)throw new Error('PET_PACKAGE_DATES_INVALID');
      if (typeof r.credits !== 'number' || !Number.isInteger(r.credits) || r.credits < 1 || r.credits > 1000) throw new Error('PET_CREDITS_INVALID');
      if (r.noShowPolicy !== 'release' && r.noShowPolicy !== 'consume') throw new Error('PET_NOSHOW_POLICY_INVALID');
      return { petId: id(r.petId), credits: r.credits, noShowPolicy: r.noShowPolicy, ...(dates??{}) };
    },
    validateState(_next: {status: string; data: Data}, current?: {status: string; data: Data}) {
      if (current) throw new Error('Issued package terms are permanent. Issue another package for additional visits.');
    },
  },
  package_renewal: {
    managerOnly:true,initial:'draft',transitions:{draft:['paused','approved','voided'],paused:['draft','voided'],approved:[],voided:[]},
    parent:{kind:'visit_package',field:'packageId'},
    parse(raw:unknown):Data{
      const copied=['petId','serviceType','noShowPolicy','previousValidThrough'];
      const present=(keys:string[])=>raw!==null&&typeof raw==='object'&&keys.some(key=>Object.hasOwn(raw,key));
      const hasCopied=present(copied),hasReceipt=present(['successorPackageId']);
      const r=exact(raw,['packageId','successorLabel','credits','validFrom','validThrough',...(hasCopied?copied:[]),
        ...(hasReceipt?['successorPackageId']:[])]);
      const validFrom=date(r.validFrom),validThrough=date(r.validThrough),days=(Date.parse(validThrough)-Date.parse(validFrom))/86400000;
      if(days<0||days>365)throw new Error('PET_PACKAGE_RENEWAL_DATES_INVALID');
      if(typeof r.credits!=='number'||!Number.isInteger(r.credits)||r.credits<1||r.credits>1000)
        throw new Error('PET_CREDITS_INVALID');
      const data:Data={packageId:id(r.packageId),successorLabel:string(r.successorLabel,120),credits:r.credits,validFrom,validThrough};
      if(hasCopied){
        if(r.noShowPolicy!=='release'&&r.noShowPolicy!=='consume')throw new Error('PET_NOSHOW_POLICY_INVALID');
        Object.assign(data,{petId:id(r.petId),serviceType:visitService(r.serviceType),noShowPolicy:r.noShowPolicy,
          previousValidThrough:date(r.previousValidThrough)});
      }
      if(hasReceipt)data.successorPackageId=id(r.successorPackageId);
      return data;
    },
    validateState(next:{status:string;data:Data},current?:{status:string;data:Data}){
      if(current&&(current.status===next.status||!['draft','paused'].includes(current.status)||
        Object.keys(current.data).some(k=>current.data[k]!==next.data[k])))
        throw new Error('Renewal terms are immutable. Void and replace a draft to revise them.');
    },
  },
  package_freeze: {
    managerWriteOnly:true,initial:'draft',transitions:{draft:['active','voided'],active:['thawed'],voided:[],thawed:[]},
    parent:{kind:'visit_package',field:'packageId'},
    parse(raw:unknown):Data{
      const r=exact(raw,['packageId','from','through','reason']);
      const from=date(r.from),through=date(r.through);
      const days=(Date.parse(through)-Date.parse(from))/86400000;
      if(days<0||days>89)throw new Error('PET_PACKAGE_FREEZE_RANGE_INVALID');
      if(r.reason!=='client_pause'&&r.reason!=='operating_pause')throw new Error('PET_PACKAGE_FREEZE_REASON_INVALID');
      return {packageId:id(r.packageId),from,through,reason:r.reason};
    },
    validateState(next:{status:string;data:Data},current?:{status:string;data:Data}){
      if(current&&(current.status===next.status||Object.keys(current.data).some(k=>current.data[k]!==next.data[k])))
        throw new Error('Freeze terms are immutable. Void, thaw, or record a new review to change the dates.');
    },
  },
  package_adjustment: {
    managerOnly:true,initial:'recorded',transitions:{recorded:[]},
    parent:{kind:'visit_package',field:'packageId'},
    parse(raw:unknown):Data{
      const hasVersion=raw!==null&&typeof raw==='object'&&Object.hasOwn(raw,'visitVersion');
      const r=exact(raw,['packageId','visitId','action','reason',...(hasVersion?['visitVersion']:[])]);
      const visitVersion=r.visitVersion;
      if(hasVersion&&(typeof visitVersion!=='number'||!Number.isSafeInteger(visitVersion)||visitVersion<1))throw new Error('PET_PACKAGE_ADJUSTMENT_VERSION_INVALID');
      if(r.action!=='restore'&&r.action!=='reverse')throw new Error('PET_PACKAGE_ADJUSTMENT_INVALID');
      if(r.action==='restore'&&r.reason!=='service_recovery'&&r.reason!=='recording_correction'||
        r.action==='reverse'&&r.reason!=='reverse_error')throw new Error('PET_PACKAGE_ADJUSTMENT_REASON_INVALID');
      return {packageId:id(r.packageId),visitId:id(r.visitId),...(typeof visitVersion==='number'?{visitVersion}:{}),action:r.action,reason:r.reason as string};
    },
    validateState(_next:unknown,current?:unknown){
      if(current)throw new Error('Recorded adjustments cannot be changed.');
    },
  },
  household: {
    initial: 'active', transitions: { active: [] },
    parse(raw: unknown): Data {
      const r = exact(raw, ['handoff']);
      return { handoff: string(r.handoff, 400, false) };
    },
  },
  pet_profile: {
    initial: 'active', transitions: { active: [] },
    parent: { kind: 'household', field: 'householdId' },
    parse(raw: unknown): Data {
      const r = exact(raw, ['householdId', 'species', 'handling']);
      if (r.species !== 'Dog' && r.species !== 'Cat' && r.species !== 'Other') throw new Error('PET_SPECIES_INVALID');
      return { householdId: id(r.householdId), species: r.species, handling: string(r.handling, 500, false) };
    },
  },
  visit_time_export_review: {
    managerOnly:true,initial:'recorded',transitions:{recorded:[]},
    parse(raw:unknown):Data{
      const fields=['workerId','from','through','reviewIntentId'];
      const optional=['snapshotJson','evidenceDigest','reviewedAt','reviewedBy','unplaced','state']
        .filter(key=>raw!==null&&typeof raw==='object'&&Object.hasOwn(raw,key));
      const r=exact(raw,[...fields,...optional]);
      const data:Data={workerId:id(r.workerId),from:date(r.from),through:date(r.through),reviewIntentId:id(r.reviewIntentId)};
      if(optional.includes('snapshotJson'))data.snapshotJson=string(r.snapshotJson,1250);
      if(optional.includes('evidenceDigest')){
        if(typeof r.evidenceDigest!=='string'||!/^[a-f0-9]{64}$/.test(r.evidenceDigest))throw new Error('PET_TIME_EXPORT_EVIDENCE_INVALID');
        data.evidenceDigest=r.evidenceDigest;
      }
      if(optional.includes('reviewedAt'))data.reviewedAt=string(r.reviewedAt,32);
      if(optional.includes('reviewedBy'))data.reviewedBy=id(r.reviewedBy);
      if(optional.includes('unplaced')){
        if(typeof r.unplaced!=='number'||!Number.isSafeInteger(r.unplaced)||r.unplaced<0)throw new Error('PET_TIME_EXPORT_EVIDENCE_INVALID');
        data.unplaced=r.unplaced;
      }
      if(optional.includes('state')){
        if(!['recorded','unknown','empty','unknown_limit'].includes(String(r.state)))throw new Error('PET_TIME_EXPORT_EVIDENCE_INVALID');
        data.state=String(r.state);
      }
      return data;
    },
  },
  worker_availability:{
    managerOnly:true,initial:'active',transitions:{active:['released'],released:[]},parent:{kind:'worker_qualification',field:'qualificationId'},
    parse(raw:unknown):Data{
      const r=exact(raw,['qualificationId','qualificationVersion','workerId','from','through','weekdayMask','opens','closes']);const from=date(r.from),through=date(r.through),opens=time(r.opens),closes=time(r.closes);
      if(through<from||Date.parse(through)-Date.parse(from)>89*86400000||opens>=closes||typeof r.weekdayMask!=='number'||!Number.isInteger(r.weekdayMask)||r.weekdayMask<1||r.weekdayMask>127||typeof r.qualificationVersion!=='number'||!Number.isSafeInteger(r.qualificationVersion)||r.qualificationVersion<1)throw new Error('PET_WORKER_HOURS_INVALID');
      return {qualificationId:id(r.qualificationId),qualificationVersion:r.qualificationVersion,workerId:id(r.workerId),from,through,weekdayMask:r.weekdayMask,opens,closes};
    },
    validateState(next:{status:string;data:Data},current?:{status:string;data:Data}){
      if(current&&(current.status!=='active'||next.status!=='released'||Object.keys(current.data).some(k=>current.data[k]!==next.data[k])))throw new Error('Release the recorded schedule before creating revised working hours.');
    },
  },
  worker_time_off: {
    managerOnly:true,initial:'draft',transitions:{draft:['active','withdrawn'],active:['withdrawn'],withdrawn:[]},
    parent:{kind:'worker_qualification',field:'qualificationId'},
    parse(raw:unknown):Data{
      const privateFields=['workerId','workerLabel','reviewCount','reviewVisits'];
      const hasReceipt=raw!==null&&typeof raw==='object'&&privateFields.some(key=>Object.hasOwn(raw,key));
      const timed=raw!==null&&typeof raw==='object'&&['fromTime','throughTime'].some(key=>Object.hasOwn(raw,key));
      const r=exact(raw,['qualificationId','from','through','privateReason',...(hasReceipt?privateFields:[]),
        ...(timed?['fromTime','throughTime']:[])]);

      const from=date(r.from),through=date(r.through);
      const range=(Date.parse(through)-Date.parse(from))/86400000;
      if(!Number.isInteger(range)||range<0||range>89)throw new Error('PET_TIME_OFF_RANGE_INVALID');
      const hours=timed?{fromTime:time(r.fromTime),throughTime:time(r.throughTime)}:null;
      if(hours&&(from!==through||hours.fromTime>=hours.throughTime))throw new Error('PET_TIME_OFF_INTERVAL_INVALID');
      const base:Data={qualificationId:id(r.qualificationId),from,through,privateReason:string(r.privateReason,300),...(hours??{})};
      if(hasReceipt){
        if(typeof r.reviewCount!=='number'||!Number.isSafeInteger(r.reviewCount)||r.reviewCount<0)throw new Error('PET_TIME_OFF_REVIEW_INVALID');
        Object.assign(base,{workerId:id(r.workerId),workerLabel:string(r.workerLabel,160),
          reviewCount:r.reviewCount,reviewVisits:string(r.reviewVisits,16000)});
      }
      return base;
    },
    validateState(next:{status:string;data:Data},current?:{status:string;data:Data}){
      if(current&&(current.status===next.status||current.data.fromTime!==next.data.fromTime||
        current.data.throughTime!==next.data.throughTime||Object.keys(current.data).some(key=>current.data[key]!==next.data[key])))
        throw new Error('Record a new reviewed period to change the dates or the note.');
    },
  },
  request_slot_apply_receipt: {
    managerOnly:true,initial:'recorded',transitions:{recorded:[]},
    parse():Data{throw new Error('PET_SLOT_APPLY_RECEIPT_INTERNAL');},
  },
  request_slot_review: {
    managerOnly:true,initial:'recorded',transitions:{recorded:[]},parent:{kind:'staff_request_intake',field:'requestId'},
    parse(raw:unknown):Data{
      const fields=['requestId','requestVersion','reviewIntentId','firstTime','secondTime'];
      const optional=['visitId','visitVersion','checkedDate','checkedAt','checkedBy','results']
        .filter(key=>raw!==null&&typeof raw==='object'&&Object.hasOwn(raw,key));
      const r=exact(raw,[...fields,...optional]);
      const first=time(r.firstTime),second=r.secondTime===null?null:time(r.secondTime);
      if(second===first||typeof r.requestVersion!=='number'||!Number.isSafeInteger(r.requestVersion)||r.requestVersion<1)
        throw new Error('PET_REQUEST_SLOT_INVALID');
      const data:Data={requestId:id(r.requestId),requestVersion:r.requestVersion,reviewIntentId:id(r.reviewIntentId),
        firstTime:first,secondTime:second};
      if(optional.includes('visitId'))data.visitId=id(r.visitId);
      if(optional.includes('visitVersion')){
        if(typeof r.visitVersion!=='number'||!Number.isSafeInteger(r.visitVersion)||r.visitVersion<1)throw new Error('PET_REQUEST_SLOT_INVALID');
        data.visitVersion=r.visitVersion;
      }
      if(optional.includes('checkedDate'))data.checkedDate=date(r.checkedDate);
      if(optional.includes('checkedAt'))data.checkedAt=string(r.checkedAt,32);
      if(optional.includes('checkedBy'))data.checkedBy=id(r.checkedBy);
      if(optional.includes('results'))data.results=string(r.results,1000);
      return data;
    },
  },
  staff_request_intake: {
    managerOnly:true,initial:'pending',transitions:{pending:['follow_up_reviewed','declined','closed_stale'],
      follow_up_reviewed:[],declined:[],closed_stale:[]},parent:{kind:'service_booking',field:'visitId'},
    parse(raw:unknown):Data{
      const fields=['householdId','petId','visitId','visitVersion','requestType','source','preferredDate','preferredWindow','staffVerified'];
      const optional=['originalDate','originalTime','recordedAt','recordedBy','reviewedAt','reviewedBy','reviewReason',
        'timingOutcome','timingReviewId','timingReviewVersion','timingStaffVerified','timingCheckedDate','timingAlternatives',
        'timingAppliedReceiptId','timingAppliedReceiptVersion','timingAppliedVerified']
        .filter(key=>raw!==null&&typeof raw==='object'&&Object.hasOwn(raw,key));
      const r=exact(raw,[...fields,...optional]);
      if(r.staffVerified!==true||typeof r.visitVersion!=='number'||!Number.isSafeInteger(r.visitVersion)||r.visitVersion<1||
        (r.requestType!=='alternate_time'&&r.requestType!=='previsit_safety_review')||
        (r.source!=='in_person_verified'&&r.source!=='existing_verified_request'))
        throw new Error('PET_STAFF_REQUEST_INVALID');
      if(r.requestType==='alternate_time'?!['morning','afternoon','evening','any'].includes(String(r.preferredWindow)):
        r.preferredDate!==null||r.preferredWindow!==null)throw new Error('PET_STAFF_REQUEST_INVALID');
      const data:Data={householdId:id(r.householdId),petId:id(r.petId),visitId:id(r.visitId),visitVersion:r.visitVersion,
        requestType:r.requestType,source:r.source,staffVerified:true,
        preferredDate:r.requestType==='alternate_time'?date(r.preferredDate):null,
        preferredWindow:r.requestType==='alternate_time'?String(r.preferredWindow):null};
      if(optional.includes('originalDate'))data.originalDate=date(r.originalDate);
      if(optional.includes('originalTime'))data.originalTime=time(r.originalTime);
      for(const key of ['recordedAt','reviewedAt'])if(optional.includes(key))data[key]=string(r[key],32);
      for(const key of ['recordedBy','reviewedBy'])if(optional.includes(key))data[key]=id(r[key]);
      if(optional.includes('reviewReason')){
        if(!['staff_follow_up_needed','not_proceeding','booking_changed'].includes(String(r.reviewReason)))throw new Error('PET_STAFF_REQUEST_INVALID');
        data.reviewReason=String(r.reviewReason);
      }
      const command=['timingOutcome','timingReviewId','timingReviewVersion','timingStaffVerified'];
      if(command.some(key=>optional.includes(key))){
        if(command.some(key=>!optional.includes(key))||r.timingStaffVerified!==true||
          (r.timingOutcome!=='alternatives_declined'&&r.timingOutcome!=='request_withdrawn')||
          typeof r.timingReviewVersion!=='number'||!Number.isSafeInteger(r.timingReviewVersion)||r.timingReviewVersion<1||
          r.timingReviewVersion>=2147483647)throw new Error('PET_TIMING_CLOSE_INVALID');
        Object.assign(data,{timingOutcome:r.timingOutcome,timingReviewId:id(r.timingReviewId),
          timingReviewVersion:r.timingReviewVersion,timingStaffVerified:true});
      }
      const applied=['timingAppliedReceiptId','timingAppliedReceiptVersion','timingAppliedVerified'];
      if(applied.some(key=>optional.includes(key))){
        if(applied.some(key=>!optional.includes(key))||command.some(key=>optional.includes(key))||r.timingAppliedVerified!==true||
          typeof r.timingAppliedReceiptVersion!=='number'||!Number.isSafeInteger(r.timingAppliedReceiptVersion)||
          r.timingAppliedReceiptVersion<1||r.timingAppliedReceiptVersion>=2147483647)throw new Error('PET_TIMING_APPLIED_CLOSE_INVALID');
        Object.assign(data,{timingAppliedReceiptId:id(r.timingAppliedReceiptId),
          timingAppliedReceiptVersion:r.timingAppliedReceiptVersion,timingAppliedVerified:true});
      }
      if(optional.includes('timingCheckedDate'))data.timingCheckedDate=date(r.timingCheckedDate);
      if(optional.includes('timingAlternatives'))data.timingAlternatives=string(r.timingAlternatives,256);
      return data;
    },
  },
  visit_dispatch: {
    managerOnly:true,initial:'open',transitions:{open:['reassigned','closed_no_change'],reassigned:[],closed_no_change:[]},
    parent:{kind:'service_booking',field:'visitId'},
    parse(raw: unknown): Data {
      const original=['originalQualificationId','originalWorkerId','originalStaff','originalBookingVersion','visitDate','visitTime'];
      const assigned=['replacementWorkerId','replacementStaff','reassignedBookingVersion'];
      const resolution=['resolutionNote','replacementQualificationId'];
      const present=(fields:string[])=>raw!==null&&typeof raw==='object'&&fields.some(key=>Object.hasOwn(raw,key));
      const r=exact(raw,['visitId','incident','incidentNote',...(present(original)?original:[]),
        ...(present(assigned)?assigned:[]),...(present(resolution)?resolution:[]),...(present(['coverageProof'])?['coverageProof']:[]),
        ...(present(['expectedVisitVersion'])?['expectedVisitVersion']:[])]);
      if(r.incident!=='late'&&r.incident!=='missed'&&r.incident!=='coverage_gap')throw new Error('PET_DISPATCH_INCIDENT_INVALID');
      const data:Data={visitId:id(r.visitId),incident:r.incident,incidentNote:string(r.incidentNote,300)};
      if(present(['coverageProof'])){
        if(typeof r.coverageProof!=='string'||!/^[a-f0-9]{64}$/.test(r.coverageProof)||r.incident!=='coverage_gap')
          throw new Error('PET_DISPATCH_COVERAGE_INVALID');
        data.coverageProof=r.coverageProof;
      }
      function version(v:unknown){
        if(typeof v!=='number'||!Number.isSafeInteger(v)||v<1)throw new Error('PET_DISPATCH_VERSION_INVALID');
        return v;
      }
      if(present(['expectedVisitVersion'])){
        if(r.incident==='coverage_gap')throw new Error('PET_DISPATCH_VERSION_INVALID');
        data.expectedVisitVersion=version(r.expectedVisitVersion);
      }
      if(present(original))Object.assign(data,{originalQualificationId:id(r.originalQualificationId),
        originalWorkerId:id(r.originalWorkerId),originalStaff:string(r.originalStaff,100),
        originalBookingVersion:version(r.originalBookingVersion),visitDate:date(r.visitDate),visitTime:time(r.visitTime)});
      if(present(resolution))Object.assign(data,{resolutionNote:string(r.resolutionNote,300),
        replacementQualificationId:r.replacementQualificationId===null?null:id(r.replacementQualificationId)});
      if(present(assigned))Object.assign(data,{replacementWorkerId:id(r.replacementWorkerId),replacementStaff:string(r.replacementStaff,100),
        reassignedBookingVersion:version(r.reassignedBookingVersion)});
      return data;
    },
    validateState(next: {status: string; data: Data}, current?: {status: string; data: Data}) {
      if(current&&(current.status!=='open'||next.status==='open'))throw new Error('The incident cannot be amended after recording.');
      if(current&&['incident','incidentNote'].some(key=>current.data[key]!==next.data[key]))throw new Error('The original incident cannot be changed.');
      if(next.status!=='open'&&!next.data.resolutionNote)throw new Error('Document the decision before closing dispatch.');
      if(next.status==='reassigned'&&!next.data.replacementQualificationId)throw new Error('Choose a qualified replacement worker.');
      if(next.status==='closed_no_change'&&next.data.replacementQualificationId!==null)throw new Error('No replacement belongs on this resolution.');
    },
  },
  training_goal: {
    managerWriteOnly:true,initial:'working',transitions:{working:['achieved','retired'],achieved:[],retired:[]},
    parent:{kind:'pet_profile',field:'petId'},
    parse(raw: unknown): Data {
      const hasMeasure=raw!==null&&typeof raw==='object'&&['achievementVisitId','achievementVisitVersion'].some(key=>Object.hasOwn(raw,key));
      const r=exact(raw,['petId','goalLabel','targetPercent','minimumTrials',...(hasMeasure?['achievementVisitId','achievementVisitVersion']:[])]);
      if(typeof r.targetPercent!=='number'||!Number.isInteger(r.targetPercent)||r.targetPercent<1||r.targetPercent>100||
        typeof r.minimumTrials!=='number'||!Number.isInteger(r.minimumTrials)||r.minimumTrials<1||r.minimumTrials>100)
        throw new Error('PET_PROGRESS_TARGET_INVALID');
      const data:Data={petId:id(r.petId),goalLabel:string(r.goalLabel,100),targetPercent:r.targetPercent,minimumTrials:r.minimumTrials};
      if(hasMeasure){
        if(typeof r.achievementVisitVersion!=='number'||!Number.isSafeInteger(r.achievementVisitVersion)||r.achievementVisitVersion<1||
          r.achievementVisitVersion>2147483646)throw new Error('PET_GOAL_ACHIEVEMENT_VERSION_INVALID');
        Object.assign(data,{achievementVisitId:id(r.achievementVisitId),achievementVisitVersion:r.achievementVisitVersion});
      }
      return data;
    },
    validateState(next: {status: string; data: Data}, current?: {status: string; data: Data}) {
      if(current&&(current.status!=='working'||next.status==='working'||
        Object.keys(current.data).some(field=>next.data[field]!==current.data[field])))
        throw new Error('Recorded goal settings cannot be changed. Retire the goal before starting a new one.');
    },
  },
  private_visit_series: {
    managerOnly:true,initial:'draft',transitions:{draft:['published','voided'],published:[],voided:[]},
    parent:{kind:'pet_profile',field:'petId'},
    parse(raw:unknown):Data{
      const serverKeys=['preview','workerLabel','roomLabel'];
      const hasPreview=raw!==null&&typeof raw==='object'&&serverKeys.some(k=>Object.hasOwn(raw,k));
      const r=exact(raw,['petId','workerQualificationId','roomId','packageId','serviceType','label','startsOn','startTime','duration','sessions','timeZone',
        ...(hasPreview?serverKeys:[])]);
      if(typeof r.sessions!=='number'||!Number.isInteger(r.sessions)||r.sessions<2||r.sessions>12)
        throw new Error('PET_SERIES_COUNT_INVALID');
      const startTime=time(r.startTime),length=duration(r.duration);
      const [h,m]=startTime.split(':').map(Number);
      if(h*60+m+length>1440)throw new Error('PET_SERIES_INTERVAL_INVALID');
      let zone:string;
      try{zone=normalizePetClassZone(string(r.timeZone,100));}
      catch{throw new Error('PET_CLASS_TIME_ZONE_INVALID');}
      const data:Data={petId:id(r.petId),workerQualificationId:id(r.workerQualificationId),roomId:id(r.roomId),
        packageId:r.packageId===null?null:id(r.packageId),serviceType:visitService(r.serviceType),label:string(r.label,120),
        startsOn:date(r.startsOn),startTime,duration:length,sessions:r.sessions,timeZone:zone};
      if(hasPreview)Object.assign(data,{preview:string(r.preview,1200),workerLabel:string(r.workerLabel,100),roomLabel:string(r.roomLabel,140)});
      return data;
    },
    validateState(next:{status:string;data:Data},current?:{status:string;data:Data}){
      if(current&&(current.status!=='draft'||next.status==='draft'||Object.keys(current.data).some(field=>next.data[field]!==current.data[field])))
        throw new Error('Reviewed series terms cannot change. Void the draft and create a new preview.');
    },
  },
  class_series: {
    managerOnly:true,initial:'draft',transitions:{draft:['published','cancelled'],published:[],cancelled:[]},
    parse(raw: unknown): Data {
      const hasPrerequisite=raw!==null&&typeof raw==='object'&&Object.hasOwn(raw,'prerequisiteId');
      const hasPreview=raw!==null&&typeof raw==='object'&&Object.hasOwn(raw,'preview');
      const trainer=['trainerQualificationId','trainerQualificationVersion'];
      const withTrainer=raw!==null&&typeof raw==='object'&&trainer.some(key=>Object.hasOwn(raw,key));
      const r=exact(raw,['classLabel','startsOn','startTime','duration','capacity','sessions','timeZone',...(hasPreview?['preview']:[]),...(hasPrerequisite?['prerequisiteId']:[]),...(withTrainer?trainer:[])]);
      if(typeof r.sessions!=='number'||!Number.isInteger(r.sessions)||r.sessions<2||r.sessions>12)
        throw new Error('PET_SERIES_COUNT_INVALID');
      if(typeof r.capacity!=='number'||!Number.isInteger(r.capacity)||r.capacity<1||r.capacity>20)
        throw new Error('PET_CLASS_CAPACITY_INVALID');
      const startTime=time(r.startTime), length=duration(r.duration);
      const [hour,minute]=startTime.split(':').map(Number);
      if(hour*60+minute+length>1440)throw new Error('PET_CLASS_INTERVAL_INVALID');
      let timeZone:string;
      try { timeZone=normalizePetClassZone(string(r.timeZone,100)); }
      catch { throw new Error('PET_CLASS_TIME_ZONE_INVALID'); }
      if(withTrainer&&(typeof r.trainerQualificationVersion!=='number'||!Number.isSafeInteger(r.trainerQualificationVersion)||
        r.trainerQualificationVersion<1||r.trainerQualificationVersion>=2147483647))throw new Error('PET_CLASS_TRAINER_VERSION_INVALID');
      return {classLabel:string(r.classLabel,100),startsOn:date(r.startsOn),startTime,duration:length,capacity:r.capacity,
        sessions:r.sessions,timeZone,...(withTrainer?{trainerQualificationId:id(r.trainerQualificationId),
          trainerQualificationVersion:r.trainerQualificationVersion as number}:{}),...(hasPrerequisite?{prerequisiteId:id(r.prerequisiteId)}:{}),...(hasPreview?{preview:string(r.preview,1000)}:{})};
    },
    validateState(next: {status: string; data: Data}, current?: {status: string; data: Data}) {
      if(current&&(current.status!=='draft'||next.status==='draft'||
        current.data.prerequisiteId!==next.data.prerequisiteId||Object.keys(current.data).some(key=>current.data[key]!==next.data[key])))
        throw new Error('Series settings cannot be edited. Cancel the draft and make a new preview.');
    },
  },
  group_class: {
    managerWriteOnly: true, initial: 'open', transitions: { open: ['completed','cancelled'], completed: [], cancelled: [] },
    parse(raw: unknown): Data {
      const hasPrerequisite=raw!==null&&typeof raw==='object'&&Object.hasOwn(raw,'prerequisiteId');
      const hasSeries=raw!==null&&typeof raw==='object'&&Object.hasOwn(raw,'seriesId');
      const hasZone=raw!==null&&typeof raw==='object'&&Object.hasOwn(raw,'timeZone');
      const hasInstant=raw!==null&&typeof raw==='object'&&Object.hasOwn(raw,'startsAtUtc');
      const r=exact(raw,['classLabel','date','startTime','duration','capacity',...(hasSeries?['seriesId']:[]),...(hasZone?['timeZone']:[]),...(hasInstant?['startsAtUtc']:[]),...(hasPrerequisite?['prerequisiteId']:[])]);
      if(hasSeries&&(!hasZone||!hasInstant)||hasInstant&&!hasZone)throw new Error('PET_CLASS_TIME_ZONE_INVALID');
      if(typeof r.capacity!=='number'||!Number.isInteger(r.capacity)||r.capacity<1||r.capacity>20)
        throw new Error('PET_CLASS_CAPACITY_INVALID');
      const startTime=time(r.startTime), durationMinutes=duration(r.duration);
      const [hour,minute]=startTime.split(':').map(Number);
      if(hour*60+minute+durationMinutes>1440)throw new Error('PET_CLASS_INTERVAL_INVALID');
      const onDate=date(r.date);
      let zoneFields:Data={};
      if(hasSeries)zoneFields={seriesId:id(r.seriesId),timeZone:string(r.timeZone,100),startsAtUtc:string(r.startsAtUtc,24)};
      else if(hasZone){
        const timeZone=normalizePetClassZone(string(r.timeZone,100));
        const occurrence=resolvePetOccurrence(onDate,startTime,timeZone,durationMinutes);
        if(hasInstant&&r.startsAtUtc!==occurrence.startsAtUtc)throw new Error('PET_CLASS_TIME_ZONE_INVALID');
        zoneFields={timeZone,startsAtUtc:occurrence.startsAtUtc};
      }
      return {classLabel:string(r.classLabel,100),date:onDate,startTime,duration:durationMinutes,capacity:r.capacity,
        ...(hasPrerequisite?{prerequisiteId:id(r.prerequisiteId)}:{}),...zoneFields};
    },
    validateState(next: {status: string; data: Data}, current?: {status: string; data: Data}) {
      if(current&&(current.status!=='open'||next.status==='open'||
        ['prerequisiteId','seriesId','timeZone','startsAtUtc'].some(key=>current.data[key]!==next.data[key])||Object.keys(current.data).some(field=>current.data[field]!==next.data[field])))
        throw new Error('Class terms cannot be edited. Close the class or cancel it and create another.');
    },
  },
  class_drop_in: {
    managerOnly:true,initial:'recorded',transitions:{recorded:[]},parent:{kind:'group_class',field:'classId'},
    parse(raw:unknown):Data{
      const r=exact(raw,['classId','petId','date','qualificationId']);
      return {classId:id(r.classId),petId:id(r.petId),date:date(r.date),qualificationId:id(r.qualificationId)};
    },
  },
  class_graduation: {
    managerOnly:true,initial:'draft',transitions:{draft:['approved','voided'],approved:[],voided:[]},
    parent:{kind:'class_series',field:'seriesId'},
    parse(raw:unknown):Data{
      const evidence=['seriesLabel','petLabel','attendance','attendedCount','requiredCount','goalLabel','goalStatus','goalVisitId',
        'observedAttempts','observedSuccesses','targetPercent','minimumTrials','metRequirements'];
      const receipt=['approvedAt','approvedBy'];
      const present=(keys:string[])=>raw!==null&&typeof raw==='object'&&keys.some(key=>Object.hasOwn(raw,key));
      const hasEvidence=present(evidence),hasReceipt=present(receipt);
      const r=exact(raw,['seriesId','petId','goalId',...(hasEvidence?evidence:[]),...(hasReceipt?receipt:[])]);
      const data:Data={seriesId:id(r.seriesId),petId:id(r.petId),goalId:id(r.goalId)};
      function integer(v:unknown,max:number){
        if(typeof v!=='number'||!Number.isInteger(v)||v<0||v>max)throw new Error('PET_GRADUATION_EVIDENCE_INVALID');
        return v;
      }
      if(hasEvidence){
        if(typeof r.metRequirements!=='boolean'||!['working','achieved','retired'].includes(String(r.goalStatus)))
          throw new Error('PET_GRADUATION_EVIDENCE_INVALID');
        Object.assign(data,{seriesLabel:string(r.seriesLabel,100),petLabel:string(r.petLabel,160),
          attendance:string(r.attendance,1950),attendedCount:integer(r.attendedCount,12),requiredCount:integer(r.requiredCount,12),
          goalLabel:string(r.goalLabel,100),goalStatus:r.goalStatus,goalVisitId:r.goalVisitId===null?null:id(r.goalVisitId),
          observedAttempts:r.observedAttempts===null?null:integer(r.observedAttempts,100),
          observedSuccesses:r.observedSuccesses===null?null:integer(r.observedSuccesses,100),targetPercent:integer(r.targetPercent,100),
          minimumTrials:integer(r.minimumTrials,100),metRequirements:r.metRequirements});
      }
      if(hasReceipt)Object.assign(data,{approvedAt:string(r.approvedAt,32),approvedBy:id(r.approvedBy)});
      return data;
    },
    validateState(next:{status:string;data:Data},current?:{status:string;data:Data}){
      if(current&&(current.status!=='draft'||next.status==='draft'||Object.keys(current.data).some(key=>next.data[key]!==current.data[key])))
        throw new Error('Graduation reviews cannot be edited. Void the draft before recording new evidence.');
    },
  },
  class_makeup: {
    managerOnly:true,initial:'draft',transitions:{draft:['approved','voided'],approved:[],voided:[]},
    parent:{kind:'class_enrollment',field:'sourceEnrollmentId'},
    parse(raw:unknown):Data{
      const snapshot=['petId','sourceClassId','sourceDate','targetDate','classLabel'];
      const present=(keys:string[])=>raw!==null&&typeof raw==='object'&&keys.some(key=>Object.hasOwn(raw,key));
      const hasSnapshot=present(snapshot),hasReceipt=present(['enrollmentId']);
      const r=exact(raw,['sourceEnrollmentId','targetClassId','reason',...(hasSnapshot?snapshot:[]),...(hasReceipt?['enrollmentId']:[])]);
      if(r.reason!=='service_recovery'&&r.reason!=='manager_exception'&&r.reason!=='interrupted_service_recovery')throw new Error('PET_CLASS_MAKEUP_REASON_INVALID');
      const data:Data={sourceEnrollmentId:id(r.sourceEnrollmentId),targetClassId:id(r.targetClassId),reason:r.reason};
      if(hasSnapshot)Object.assign(data,{petId:id(r.petId),sourceClassId:id(r.sourceClassId),sourceDate:date(r.sourceDate),
        targetDate:date(r.targetDate),classLabel:string(r.classLabel,100)});
      if(hasReceipt)data.enrollmentId=id(r.enrollmentId);
      return data;
    },
    validateState(next:{status:string;data:Data},current?:{status:string;data:Data}){
      if(current&&(current.status!=='draft'||next.status==='draft'||Object.keys(current.data).some(k=>current.data[k]!==next.data[k])))
        throw new Error('Keep the reviewed terms. Void a draft to review a different makeup.');
    },
  },
  class_makeup_cancel:{
    managerOnly:true,initial:'recorded',transitions:{recorded:[]},
    parent:{kind:'class_makeup',field:'makeupId'},
    parse(raw:unknown):Data{
      const r=exact(raw,['makeupId','makeupVersion','enrollmentId','enrollmentVersion','classVersion','reason','managerVerified']);
      const numeric=(value:unknown)=>{
        if(typeof value!=='number'||!Number.isSafeInteger(value)||value<1||value>=2147483647)
          throw new Error('PET_MAKEUP_CANCEL_VERSION_INVALID');
        return value;
      };
      if(r.managerVerified!==true)throw new Error('PET_MAKEUP_CANCEL_ATTESTATION_INVALID');
      if(r.reason!=='pet_unavailable'&&r.reason!=='class_will_not_run'&&r.reason!=='internal_scheduling_change')
        throw new Error('PET_MAKEUP_CANCEL_REASON_INVALID');
      return {makeupId:id(r.makeupId),makeupVersion:numeric(r.makeupVersion),enrollmentId:id(r.enrollmentId),
        enrollmentVersion:numeric(r.enrollmentVersion),classVersion:numeric(r.classVersion),reason:r.reason,managerVerified:true};
    },
    validateState(_next:{status:string;data:Data},current?:{status:string;data:Data}){
      if(current)throw new Error('Recorded makeup cancellations cannot be changed.');
    },
  },
  class_waitlist: {
    initial:'queued', transitions:{queued:['offered','withdrawn','deferred'],offered:['accepted','withdrawn','expired','deferred'],accepted:[],withdrawn:[],expired:[],deferred:[]},
    parent:{kind:'group_class',field:'classId'},
    parse(raw: unknown): Data {
      const optional=['queuePosition','offerExpiresAt','enrollmentId'].filter(field =>
        raw!==null&&typeof raw==='object'&&Object.hasOwn(raw,field));
      const r=exact(raw,['classId','petId',...optional]);
      const data:Data={classId:id(r.classId),petId:id(r.petId)};
      if(optional.includes('queuePosition')){
        if(typeof r.queuePosition!=='number'||!Number.isSafeInteger(r.queuePosition)||r.queuePosition<1)
          throw new Error('PET_WAITLIST_POSITION_INVALID');
        data.queuePosition=r.queuePosition;
      }
      if(optional.includes('offerExpiresAt')){
        if(typeof r.offerExpiresAt!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(r.offerExpiresAt)||
          !Number.isFinite(Date.parse(r.offerExpiresAt)))throw new Error('PET_WAITLIST_EXPIRY_INVALID');
        data.offerExpiresAt=r.offerExpiresAt;
      }
      if(optional.includes('enrollmentId'))data.enrollmentId=id(r.enrollmentId);
      return data;
    },
    validateState(next: {status: string; data: Data}, current?: {status: string; data: Data}) {
      if(current&&(!['queued','offered'].includes(current.status)||next.status===current.status||current.data.petId!==next.data.petId))
        throw new Error('A waitlist record can no longer change.');
    },
  },
  class_enrollment: {
    initial:'reserved', transitions:{reserved:['attended','no_show','cancelled'],attended:[],no_show:[],cancelled:[]},
    parent:{kind:'group_class',field:'classId'},
    parse(raw: unknown): Data {
      const r=exact(raw,['classId','petId']);
      return {classId:id(r.classId),petId:id(r.petId)};
    },
    validateState(next: {status: string; data: Data}, current?: {status: string; data: Data}) {
      if(current&&(current.status!=='reserved'||next.status==='reserved'||current.data.petId!==next.data.petId))
        throw new Error('A recorded enrollment can no longer change.');
    },
  },
  pet_room: {
    managerWriteOnly: true, initial: 'available', transitions: { available: ['retired'], retired: [] },
    parse(raw: unknown): Data {
      const r=exact(raw,['roomLabel','capacity','turnaroundMinutes']);
      if(typeof r.capacity!=='number'||!Number.isInteger(r.capacity)||r.capacity<1||r.capacity>20)
        throw new Error('PET_ROOM_CAPACITY_INVALID');
      if(typeof r.turnaroundMinutes!=='number'||!Number.isInteger(r.turnaroundMinutes)||r.turnaroundMinutes<0||r.turnaroundMinutes>60)
        throw new Error('PET_ROOM_TURNAROUND_INVALID');
      return {roomLabel:string(r.roomLabel,100),capacity:r.capacity,turnaroundMinutes:r.turnaroundMinutes};
    },
    validateState(next: {status: string; data: Data}, current?: {status: string; data: Data}) {
      if(current&&(current.status!=='available'||next.status!=='retired'||
        ['roomLabel','capacity','turnaroundMinutes'].some(field=>current.data[field]!==next.data[field])))
        throw new Error('Room settings cannot be changed. Retire the room when it has no open visits.');
    },
  },
  pet_room_closure: {
    managerOnly:true,initial:'closed_for_booking',transitions:{closed_for_booking:['released'],released:[]},
    parent:{kind:'pet_room',field:'roomId'},
    parse(raw:unknown):Data {
      const partial=!!raw&&typeof raw==='object'&&(Object.hasOwn(raw,'fromTime')||Object.hasOwn(raw,'throughTime'));
      const r=exact(raw,['roomId','roomVersion','fromDate','throughDate','reason',...(partial?['fromTime','throughTime']:[])]);
      const fromDate=date(r.fromDate),throughDate=date(r.throughDate);
      if(throughDate<fromDate||Date.parse(throughDate)-Date.parse(fromDate)>30*86400000||
        typeof r.roomVersion!=='number'||!Number.isSafeInteger(r.roomVersion)||r.roomVersion<1||
        !['maintenance','cleaning','operational_unavailability'].includes(String(r.reason)))throw new Error('PET_ROOM_CLOSURE_INVALID');
      const fromTime=partial?time(r.fromTime):null,throughTime=partial?time(r.throughTime):null;
      if(partial&&(fromDate!==throughDate||fromTime===null||throughTime===null||fromTime>=throughTime))throw new Error('PET_ROOM_CLOSURE_WINDOW_INVALID');
      return {roomId:id(r.roomId),roomVersion:r.roomVersion,fromDate,throughDate,reason:String(r.reason),...(partial?{fromTime:fromTime!,throughTime:throughTime!}:{})};
    },
    validateState(next:{status:string;data:Data},current?:{status:string;data:Data}) {
      if(current&&(current.status!=='closed_for_booking'||next.status!=='released'||(Object.keys(current.data).length!==Object.keys(next.data).length||Object.keys(current.data).some(k=>current.data[k]!==next.data[k]))))
        throw new Error('Release the exact recorded room closure without changing its dates.');
    },
  },
  worker_qualification: {
    managerOnly: true, initial: 'qualified', transitions: { qualified: ['revoked'], revoked: [] },
    parse(raw: unknown): Data {
      const r = exact(raw, ['workerId','effectiveFrom','validThrough']);
      const effectiveFrom = date(r.effectiveFrom), validThrough = date(r.validThrough);
      if (validThrough < effectiveFrom) throw new Error('PET_QUALIFICATION_DATES_INVALID');
      return { workerId:id(r.workerId), effectiveFrom, validThrough };
    },
    validateState(next: {status: string; data: Data}, current?: {status: string; data: Data}) {
      if (current && (current.status !== 'qualified' || next.status !== 'revoked' ||
          ['workerId','effectiveFrom','validThrough'].some(field => next.data[field] !== current.data[field]))) {
        throw new Error('Qualifications are immutable; revoke one before replacing it.');
      }
    },
  },
  eligibility_desk_receipt: {
    managerOnly:true,initial:'recorded',transitions:{recorded:[]},parent:{kind:'service_booking',field:'visitId'},
    parse(raw:unknown):Data{
      const r=exact(raw,['visitId','visitVersion','proof','disposition']);
      if(typeof r.visitVersion!=='number'||!Number.isSafeInteger(r.visitVersion)||r.visitVersion<1||
         typeof r.proof!=='string'||!/^[0-9a-f]{64}$/.test(r.proof)||
         (r.disposition!=='follow_up_required'&&r.disposition!=='monitor_expiry'))throw new Error('PET_ELIGIBILITY_RECEIPT_INVALID');
      return {visitId:id(r.visitId),visitVersion:r.visitVersion,proof:r.proof,disposition:r.disposition};
    },
  },
  service_eligibility_hold: {
    managerOnly:true,initial:'active',transitions:{active:['released'],released:[]},parent:{kind:'pet_profile',field:'petId'},
    parse(raw:unknown):Data{
      const r=exact(raw,['petId','serviceType','from','through','reason']);const from=date(r.from),through=date(r.through);
      if(through<from||!['documents_pending','service_requirements','operational_review'].includes(String(r.reason)))throw new Error('PET_SERVICE_HOLD_INVALID');
      return {petId:id(r.petId),serviceType:visitService(r.serviceType),from,through,reason:String(r.reason)};
    },
    validateState(next:{status:string;data:Data},current?:{status:string;data:Data}){
      if(current&&(current.status!=='active'||next.status!=='released'||Object.keys(current.data).some(key=>next.data[key]!==current.data[key])))throw new Error('Recorded service holds cannot be edited. Release the exact hold and record a separate reviewed hold if needed.');
    },
  },
  eligibility_review: {
    managerOnly: true, initial: 'recorded', transitions: { recorded: [] },
    parent: { kind: 'pet_profile', field: 'petId' },
    parse(raw: unknown): Data {
      const r = exact(raw, ['petId','decision','effectiveFrom','validThrough','reviewNote']);
      if (r.decision !== 'cleared' && r.decision !== 'hold') throw new Error('PET_ELIGIBILITY_DECISION_INVALID');
      const effectiveFrom = date(r.effectiveFrom);
      const validThrough = r.validThrough === null ? null : date(r.validThrough);
      if (r.decision === 'cleared' ? (!validThrough || validThrough < effectiveFrom) : validThrough !== null) {
        throw new Error('PET_ELIGIBILITY_DATES_INVALID');
      }
      return { petId: id(r.petId), decision: r.decision, effectiveFrom, validThrough, reviewNote: string(r.reviewNote, 500) };
    },
    validateState(_next: {status: string; data: Data}, current?: {status: string; data: Data}) {
      if (current) throw new Error('Recorded reviews cannot be changed. Add a new review with its own effective date.');
    },
  },
  service_booking: {
    initial: 'booked', transitions: { booked: ['arrived', 'cancelled', 'no_show'], arrived: ['completed'], completed: [], cancelled: [], no_show: [] },
    parent: { kind: 'pet_profile', field: 'petId' },
    validateState(next: { status: string; data: Data }, current?: { status: string; data: Data }) {
      if (current && ['completed','cancelled','no_show'].includes(current.status)) throw new Error('Recorded visits cannot be changed.');
      if (next.status === 'completed' && !next.data.followUp) throw new Error('Record a follow-up, or note that none is needed, before completing a visit.');
      if (next.status !== 'completed' && (next.data.followUp || next.data.ownerHomework || next.data.careOutcome || next.data.ownerSummary || next.data.trainingGoalId || next.data.homeworkEditionId || next.data.careWater || next.data.returnPet)) throw new Error('Follow-up belongs to the completed visit.');
      if (current && (current.data.packageId ?? null) !== (next.data.packageId ?? null)) throw new Error('A saved visit cannot switch packages.');
      if(current&&current.data.serviceType!==next.data.serviceType)throw new Error('A saved visit cannot change its service category. Cancel and book the correct service.');
      if (current && (current.status === 'arrived' || next.status === 'arrived')) {
        const scheduleFields = ['date', 'startTime', 'duration', 'staff', 'location', 'roomId'] as const;
        if (scheduleFields.some(field => current.data[field] !== next.data[field])) {
          throw new Error('A visit can no longer be rescheduled during or after check-in. Save schedule changes before checking in.');
        }
      }
    },
    parse(raw: unknown): Data {
      const measure=['trainingGoalId','observedAttempts','observedSuccesses','shareProgress'];
      const snapshots=['goalLabelSnapshot','targetPercentSnapshot','minimumTrialsSnapshot'];
      const trialSource=['trainingTrialSourceId','trainingTrialGoalVersion'];
      const hasTrialSource=raw!==null&&typeof raw==='object'&&trialSource.some(key=>Object.hasOwn(raw,key));
      const present=(fields:string[])=>raw!==null&&typeof raw==='object'&&fields.some(key=>Object.hasOwn(raw,key));
      const occurrence=['visitSeriesId','seriesOriginalDate'];
      const command=['applyRequestReviewId','applyRequestReviewVersion'];
      const applySlot=present(command);
      const hasOccurrence=present(occurrence);
      const observed=visitClock.filter(field=>present([field]));
      const hasCare=present([...careFields]),hasCareReceipt=present([...careReceipt]);
      const hasReturn=present([...returnFields]),hasReturnReceipt=present([...returnReceipt]);
      if(hasReturnReceipt&&!hasReturn)throw new Error('PET_RETURN_OBSERVATION_REQUIRED');
      if(hasCareReceipt&&!hasCare)throw new Error('PET_CARE_CHECKLIST_REQUIRED');
      const hasServiceType=present(['serviceType']);
      const hasMaterial=present(['homeworkEditionId']);
      const hasMaterialSnapshot=present([...homeworkFields]);
      if(hasMaterialSnapshot&&!hasMaterial)throw new Error('PET_HOMEWORK_EDITION_REQUIRED');
      const hasMeasure=present(measure),hasSnapshot=present(snapshots);
      if((hasSnapshot||hasTrialSource)&&!hasMeasure)throw new Error('PET_RECORD_INVALID');
      const hasRoom = raw !== null && typeof raw === 'object' && Object.hasOwn(raw, 'roomId');
      const hasWorker = raw !== null && typeof raw === 'object' && Object.hasOwn(raw, 'workerQualificationId');
      const hasPackage = raw !== null && typeof raw === 'object' && Object.hasOwn(raw, 'packageId');
      const hasHomework = raw !== null && typeof raw === 'object' && Object.hasOwn(raw, 'ownerHomework');
      const hasReport = raw !== null && typeof raw === 'object' && (Object.hasOwn(raw, 'careOutcome') || Object.hasOwn(raw, 'ownerSummary'));
      const r = exact(raw, ['petId', 'date', 'startTime', 'duration', 'staff', 'location', 'instruction', 'followUp', ...(hasPackage ? ['packageId'] : []), ...(hasHomework ? ['ownerHomework'] : []), ...(hasReport ? ['careOutcome','ownerSummary'] : []), ...(hasWorker ? ['workerQualificationId'] : []), ...(hasRoom ? ['roomId'] : []), ...(hasMeasure?measure:[]), ...(hasSnapshot?snapshots:[]), ...(hasTrialSource?trialSource:[]), ...(hasMaterial?['homeworkEditionId']:[]), ...(hasMaterialSnapshot?homeworkFields:[]), ...(hasServiceType?['serviceType']:[]), ...(hasCare?careFields:[]), ...(hasCareReceipt?careReceipt:[]), ...(hasReturn?returnFields:[]), ...(hasReturnReceipt?returnReceipt:[]), ...observed,...(hasOccurrence?occurrence:[]),...(applySlot?command:[])]);
      if (hasReport && r.careOutcome !== 'as_planned' && r.careOutcome !== 'adapted' && r.careOutcome !== 'ended_early') throw new Error('PET_CARE_OUTCOME_INVALID');
      if(hasMeasure&&(typeof r.observedAttempts!=='number'||!Number.isInteger(r.observedAttempts)||r.observedAttempts<1||r.observedAttempts>100||
        typeof r.observedSuccesses!=='number'||!Number.isInteger(r.observedSuccesses)||r.observedSuccesses<0||
        r.observedSuccesses>r.observedAttempts||typeof r.shareProgress!=='boolean'))throw new Error('PET_PROGRESS_COUNT_INVALID');
      if(r.shareCareChecklist===true&&!hasReport)throw new Error('PET_CARE_REPORT_REQUIRED');
      const clocks:Data={};
      for(const field of observed)clocks[field]=field.endsWith('WorkerId')?id(r[field]):actualTime(r[field]);
      const care=hasCare?careValues(r):{};
      if(hasCareReceipt)Object.assign(care,{careRecordedAt:string(r.careRecordedAt,32),careRecordedBy:id(r.careRecordedBy)});
      const handback=hasReturn?returnValues(r):{};
      if(hasReturn&&r.serviceType!=='walking'&&r.serviceType!=='in_home')throw new Error('PET_RETURN_SERVICE_INVALID');
      if(hasReturnReceipt)Object.assign(handback,{returnRecordedAt:string(r.returnRecordedAt,32),returnRecordedBy:id(r.returnRecordedBy)});
      if(hasMaterial&&!hasReport)throw new Error('PET_HOMEWORK_REPORT_REQUIRED');
      const material:Data=hasMaterial?{homeworkEditionId:id(r.homeworkEditionId)}:{};
      if(hasMaterialSnapshot)Object.assign(material,{homeworkLabelSnapshot:string(r.homeworkLabelSnapshot,100),
        homeworkRevisionSnapshot:homeworkRevision(r.homeworkRevisionSnapshot),
        homeworkInstructionsSnapshot:string(r.homeworkInstructionsSnapshot,2000),homeworkVideoSnapshot:homeworkVideo(r.homeworkVideoSnapshot)});
      if(r.shareProgress===true&&!hasReport)throw new Error('PET_PROGRESS_REPORT_REQUIRED');
      if(hasSnapshot&&(typeof r.targetPercentSnapshot!=='number'||!Number.isInteger(r.targetPercentSnapshot)||
        r.targetPercentSnapshot<1||r.targetPercentSnapshot>100||typeof r.minimumTrialsSnapshot!=='number'||
        !Number.isInteger(r.minimumTrialsSnapshot)||r.minimumTrialsSnapshot<1||r.minimumTrialsSnapshot>100))
        throw new Error('PET_PROGRESS_TARGET_INVALID');
      const progress:Data=hasMeasure?{trainingGoalId:id(r.trainingGoalId),observedAttempts:r.observedAttempts as number,
        observedSuccesses:r.observedSuccesses as number,shareProgress:r.shareProgress as boolean}:{};
      if(hasTrialSource&&(typeof r.trainingTrialGoalVersion!=='number'||!Number.isSafeInteger(r.trainingTrialGoalVersion)||r.trainingTrialGoalVersion<1||r.trainingTrialGoalVersion>2147483646))throw new Error('PET_PROGRESS_SOURCE_INVALID');
      const imported:Data=hasTrialSource?{trainingTrialSourceId:id(r.trainingTrialSourceId),trainingTrialGoalVersion:r.trainingTrialGoalVersion as number}:{};
      const goal:Data=hasSnapshot?{goalLabelSnapshot:string(r.goalLabelSnapshot,100),targetPercentSnapshot:r.targetPercentSnapshot as number,
        minimumTrialsSnapshot:r.minimumTrialsSnapshot as number}:{};
      if(applySlot&&(typeof r.applyRequestReviewVersion!=='number'||!Number.isSafeInteger(r.applyRequestReviewVersion)||r.applyRequestReviewVersion<1))
        throw new Error('PET_SLOT_APPLY_REVIEW_VERSION_INVALID');
      return { ...(applySlot?{applyRequestReviewId:id(r.applyRequestReviewId),applyRequestReviewVersion:r.applyRequestReviewVersion as number}:{}), ...(hasOccurrence?{visitSeriesId:id(r.visitSeriesId),seriesOriginalDate:date(r.seriesOriginalDate)}:{}), ...(hasServiceType?{serviceType:visitService(r.serviceType)}:{}), ...clocks, ...care, ...handback, ...material, ...progress, ...goal, ...imported, ...(hasRoom ? {roomId: r.roomId === null ? null : id(r.roomId)} : {}), ...(hasWorker ? {workerQualificationId: r.workerQualificationId === null ? null : id(r.workerQualificationId)} : {}), ...(hasPackage ? {packageId: r.packageId === null ? null : id(r.packageId)} : {}), petId: id(r.petId), date: date(r.date), startTime: time(r.startTime), duration: duration(r.duration), staff: string(r.staff, 100), location: string(r.location, 140), instruction: string(r.instruction, 600, false), followUp: string(r.followUp, 600, false), ...(hasHomework ? {ownerHomework: string(r.ownerHomework, 1200, false)} : {}), ...(hasReport ? { careOutcome: string(r.careOutcome, 20), ownerSummary: string(r.ownerSummary, 1000) } : {}) };
    },
  },
} as const;
