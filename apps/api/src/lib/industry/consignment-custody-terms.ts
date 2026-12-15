import {and,desc,eq,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';

type Data=Record<string,string|number|boolean|null>;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Failure=(message:string)=>Error;
type Frozen={intakeOn:string;expiresOn:string;minimumNoticeDays:number;donationAllowed:boolean};
const slug='consignment',termsType='industry_v1:custody_terms';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const good=(value:unknown,min:number,max:number):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=min&&value<=max;
const nope=():never=>{throw new Error('CONSIGNMENT_CUSTODY_TERMS_INVALID');};
const date=(value:unknown):string|null=>{
  if(typeof value!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(value))return null;
  const stamp=new Date(value+'T00:00:00Z');
  return Number.isFinite(+stamp)&&stamp.toISOString().slice(0,10)===value?value:null;
};
const add=(day:string,days:number)=>new Date(Date.parse(day)+days*86_400_000).toISOString().slice(0,10);
function fields(raw:unknown,keys:string[]){
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==keys.length||keys.some(key=>!Object.hasOwn(raw,key)))
    return nope();
  return raw as Record<string,unknown>;
}
export function parseConsignmentCustodyTerms(raw:unknown):Data{
  const r=fields(raw,['consignorId','effectiveOn','saleWindowDays','minimumNoticeDays','donationAllowed','sourceReference','reviewed']);
  const effectiveOn=date(r.effectiveOn);
  if(typeof r.consignorId!=='string'||!uuid.test(r.consignorId)||!effectiveOn||r.reviewed!==true||
    !good(r.saleWindowDays,1,365)||!good(r.minimumNoticeDays,1,180)||typeof r.donationAllowed!=='boolean'||
    typeof r.sourceReference!=='string')return nope();
  const sourceReference=r.sourceReference.trim().toUpperCase();
  if(!/^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(sourceReference))return nope();
  return {consignorId:r.consignorId,effectiveOn,saleWindowDays:r.saleWindowDays,
    minimumNoticeDays:r.minimumNoticeDays,donationAllowed:r.donationAllowed,sourceReference};
}
export function readFrozenCustodyTerms(id:unknown,encoded:unknown):Frozen{
  if(typeof id!=='string'||!uuid.test(id)||typeof encoded!=='string'||encoded.length>200)return nope();
  let parsed:unknown;
  try{parsed=JSON.parse(encoded);}catch{return nope();}
  const r=fields(parsed,['intakeOn','expiresOn','minimumNoticeDays','donationAllowed']);
  const intakeOn=date(r.intakeOn),expiresOn=date(r.expiresOn);
  if(!intakeOn||!expiresOn||expiresOn<=intakeOn||expiresOn>add(intakeOn,365)||
    !good(r.minimumNoticeDays,1,180)||typeof r.donationAllowed!=='boolean')return nope();
  return {intakeOn,expiresOn,minimumNoticeDays:r.minimumNoticeDays,donationAllowed:r.donationAllowed};
}
export function freezeConsignmentCustodyTerms(id:string,data:Data,intakeOn:string):string{
  if(!date(intakeOn)||!good(data.saleWindowDays,1,365))return nope();
  return JSON.stringify(readFrozenCustodyTerms(id,JSON.stringify({
    intakeOn,expiresOn:add(intakeOn,data.saleWindowDays),minimumNoticeDays:data.minimumNoticeDays,donationAllowed:data.donationAllowed,
  })));
}
export function validateFrozenConsignmentCustody(status:string,data:Data){
  if(!Object.hasOwn(data,'custodyTermsId'))return;
  const terms=readFrozenCustodyTerms(data.custodyTermsId,data.custodyTermsSnapshot);
  if(!['withdrawn','picked_up','donated'].includes(status))return;
  const due=String(data.pickupDueOn),notice=String(data.noticeSentOn);
  if(data.custodyCause==='expiry_reviewed'&&(notice<terms.expiresOn||due<add(notice,terms.minimumNoticeDays)))
    throw new Error('Frozen expiry terms require the original sale window and full pickup notice before expiry processing.');
  if(status==='donated'){
    if(!terms.donationAllowed)throw new Error('Frozen custody terms do not allow donation for this item.');
    if(due<add(notice,terms.minimumNoticeDays)||String(data.handoffOn)<add(notice,terms.minimumNoticeDays))
      throw new Error('The frozen pickup notice window has not elapsed. No donation handoff was recorded.');
  }
}
const lane=(tenantId:string,consignorId:Data[string])=>[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,termsType),
  isNull(items.deletedAt),sql`${items.data}->>'consignorId' = ${consignorId}`];
export async function recordConsignmentCustodyTerms(tx:Tx,scope:{tenantId:string;actorId:string},data:Data,badState:Failure){
  const [prior]=await tx.select().from(items).where(and(...lane(scope.tenantId,data.consignorId),
    sql`${items.data}->>'effectiveOn' = ${data.effectiveOn}`)).limit(1);
  if(prior){
    if(prior.createdByUserId===scope.actorId&&Object.entries(data).every(([key,value])=>prior.data[key]===value))
      return {record:prior,replay:true};
    throw badState('Custody terms already exist for this consignor and effective date.');
  }
  if(String(data.effectiveOn)<new Date().toISOString().slice(0,10))
    throw badState('Choose today or a later UTC date. Previously received items are not changed.');
  const [record]=await tx.insert(items).values({
    tenantId:scope.tenantId,createdByUserId:scope.actorId,moduleSlug:slug,itemType:termsType,status:'recorded',title:'Consignor custody terms',
    data,
  }).returning();
  await tx.insert(activityFeed).values({tenantId:scope.tenantId,userId:scope.actorId,action:'consignment_custody_terms_recorded',
    entityType:termsType,entityId:record.id,metadata:{moduleSlug:slug,consignorId:data.consignorId,effectiveOn:data.effectiveOn,sourceReference:data.sourceReference}});
  return {record,replay:false};
}
export async function attachConsignmentCustodyTermsAtIntake(tx:Tx,tenantId:string,data:Data){
  const today=new Date().toISOString().slice(0,10);
  const [terms]=await tx.select({id:items.id,data:items.data}).from(items)
    .where(and(...lane(tenantId,data.consignorId),sql`${items.data}->>'effectiveOn' <= ${today}`))
    .orderBy(desc(sql`${items.data}->>'effectiveOn'`)).limit(1);
  if(terms){
    data.custodyTermsId=terms.id;
    data.custodyTermsSnapshot=freezeConsignmentCustodyTerms(terms.id,terms.data,today);
  }
}
