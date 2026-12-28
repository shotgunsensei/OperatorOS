import {randomUUID} from 'node:crypto';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import type {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {normalizeConsignmentBin} from './consignment-bin-transfer.js';
import {BATCH_CONDITIONS} from './consignment-batch-intake.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Data=Record<string,string|number|boolean|null>;
export type OwnedIntakeLine={title:string;sku:string;condition:string;binCode:string;askingCents:number;acquisitionCostCents:number};
const slug='consignment',receiptType='industry_v1:owned_intake',stockType='industry_v1:owned_stock_item';
const invalid=():never=>{throw new Error('CONSIGNMENT_OWNED_INTAKE_INVALID');};
const whole=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
function exact(raw:unknown,keys:string[]){
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==keys.length||keys.some(k=>!Object.hasOwn(raw,k)))return invalid();
  return raw as Record<string,unknown>;
}
function text(raw:unknown,min:number,max:number){
  if(typeof raw!=='string')return invalid();
  const v=raw.trim();return v.length>=min&&v.length<=max&&!/[\x00-\x1f\x7f]/.test(v)?v:invalid();
}
function day(raw:unknown){
  if(typeof raw!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(raw))return invalid();
  const d=new Date(raw+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===raw?raw:invalid();
}
export const consignmentOwnedIntakeEnabled=()=>process.env.OPERATOROS_CONSIGNMENT_OWNED_INTAKE==='1';
export function parseConsignmentOwnedIntake(raw:unknown):Data{
  const body=exact(raw,['reference','acquiredOn','ownershipBasis','rows','verified']);
  const reference=text(body.reference,3,80).toUpperCase(),acquiredOn=day(body.acquiredOn);
  if(!/^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/.test(reference)||!['purchased','donated_to_shop','existing_shop_stock'].includes(String(body.ownershipBasis))||body.verified!==true||typeof body.rows!=='string'||body.rows.length>2000)return invalid();
  let input:unknown;try{input=JSON.parse(body.rows);}catch{return invalid();}
  if(!Array.isArray(input)||input.length<1||input.length>8)return invalid();
  const seen=new Set<string>();
  const lines=input.map(raw=>{
    const l=exact(raw,['title','sku','condition','binCode','askingCents','acquisitionCostCents']);
    const title=text(l.title,2,96),sku=text(l.sku,1,48).toUpperCase();
    if(!/^[A-Z0-9][A-Z0-9_. /-]{0,47}$/.test(sku)||seen.has(sku)||!BATCH_CONDITIONS.some(c=>c===l.condition)||!whole(l.askingCents,1,99_999_999)||!whole(l.acquisitionCostCents,0,99_999_999))return invalid();
    seen.add(sku);return {title,sku,condition:String(l.condition),binCode:normalizeConsignmentBin(l.binCode),askingCents:l.askingCents,acquisitionCostCents:l.acquisitionCostCents};
  });
  return {reference,acquiredOn,ownershipBasis:String(body.ownershipBasis),requestedRows:JSON.stringify(lines)};
}
/** Acquisition basis never follows the mutable physical condition/bin. */
export function ownedIntakeBasisMatches(row:{version:number;status:string;title:string;data:Data},receiptId:string,receipt:Data,line:OwnedIntakeLine){
  const d=row.data,initial=row.version===1;
  return row.version>=1&&['received','quarantined','retired'].includes(row.status)&&row.title===line.title&&d.ownership==='shop_owned'&&d.ownedIntakeId===receiptId&&d.sku===line.sku&&
    (initial?d.condition:d.intakeCondition)===line.condition&&(initial?d.binCode:d.intakeBinCode)===line.binCode&&
    d.acquisitionCostCents===line.acquisitionCostCents&&d.askingPriceCents===line.askingCents&&d.acquiredOn===receipt.acquiredOn&&d.ownershipBasis===receipt.ownershipBasis;
}
const lane=(tenantId:string)=>[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
/** Under the same tenant/module lock as ordinary consignment receiving. No sale, payment or consignor obligation. */
export async function recordConsignmentOwnedIntake(tx:Tx,scope:{tenantId:string;actorId:string},data:Data,badState:(s:string)=>Error){
  const filters=lane(scope.tenantId),lines=JSON.parse(String(data.requestedRows)) as OwnedIntakeLine[];
  const [prior]=await tx.select().from(items).where(and(...filters,eq(items.itemType,receiptType),sql`${items.data}->>'reference'=${data.reference}`)).limit(1);
  if(prior){
    if(prior.createdByUserId!==scope.actorId||!Object.entries(data).every(([key,value])=>prior.data[key]===value))throw badState('This reference already identifies a different ownership intake.');
    let original:Array<OwnedIntakeLine&{id:string}>;
    try{original=JSON.parse(String(prior.data.receiptRows));}catch{throw badState('Original acquisition receipt cannot be verified.');}
    if(!Array.isArray(original)||original.length!==lines.length||new Set(original.map(l=>l.id)).size!==lines.length||!original.every((l,i)=>typeof l.id==='string'&&Object.entries(lines[i]).every(([k,v])=>l[k as keyof OwnedIntakeLine]===v)))throw badState('Original acquisition receipt cannot be verified.');
    const retained=await tx.select().from(items).where(and(...filters,eq(items.itemType,stockType),inArray(items.id,original.map(l=>l.id))));
    if(retained.length!==lines.length||!retained.every(r=>{const i=original.findIndex(l=>l.id===r.id),l=lines[i];return l&&r.createdByUserId===scope.actorId&&ownedIntakeBasisMatches(r,prior.id,data,l);}))throw badState('Original acquisition records are incomplete. No duplicate stock was received.');
    return {record:prior,replay:true};
  }
  if(!consignmentOwnedIntakeEnabled())throw badState('Shop-owned intake is not enabled. Do not register these items as consigned stock.');
  const today=new Date().toISOString().slice(0,10);
  if(String(data.acquiredOn)>today)throw badState('Record only ownership already acquired by the shop.');
  for(const row of lines){
    const [taken]=await tx.select({id:items.id}).from(items).where(and(...filters,inArray(items.itemType,[stockType,'industry_v1:stock_item']),sql`lower(btrim(${items.data}->>'sku'))=lower(${row.sku})`)).limit(1);
    if(taken)throw badState('A SKU already belongs to this shop. No item in the batch was received.');
  }
  const receiptId=randomUUID(),receiptRows=lines.map(line=>({id:randomUUID(),...line}));
  await tx.insert(items).values(receiptRows.map(line=>({id:line.id,tenantId:scope.tenantId,createdByUserId:scope.actorId,moduleSlug:slug,itemType:stockType,status:'received',title:line.title,
    data:{ownership:'shop_owned',ownedIntakeId:receiptId,sku:line.sku,condition:line.condition,binCode:line.binCode,askingPriceCents:line.askingCents,acquisitionCostCents:line.acquisitionCostCents,acquiredOn:data.acquiredOn,ownershipBasis:data.ownershipBasis}})));
  const [record]=await tx.insert(items).values({id:receiptId,tenantId:scope.tenantId,createdByUserId:scope.actorId,moduleSlug:slug,itemType:receiptType,status:'recorded',title:'Reviewed shop-owned intake',data:{...data,ownership:'shop_owned',receivedOn:today,itemCount:receiptRows.length,receiptRows:JSON.stringify(receiptRows)}}).returning();
  await tx.insert(activityFeed).values({tenantId:scope.tenantId,userId:scope.actorId,action:'consignment_owned_intake_recorded',entityType:receiptType,entityId:record.id,metadata:{moduleSlug:slug,itemIds:receiptRows.map(r=>r.id),ownership:'shop_owned'}});
  return {record,replay:false};
}
