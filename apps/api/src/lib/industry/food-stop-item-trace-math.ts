import {z} from 'zod';
import {estimateComponentCost} from './food-register-cost-estimate.js';
import {modifierRecipeDocument} from './food-modifier-recipe-evidence.js';

const id=z.string().regex(/^[A-Za-z0-9_-]{1,48}$/);
const name=z.string().min(1).max(200);
const money=z.number().int().min(0).max(999_999_999);
const quantity=z.number().int().min(1).max(999_999_999);
const unit=z.enum(['g','mL','each']);
const line=z.object({itemId:id,variantId:id,name,variantName:name,quantity,lineCents:money,modifiers:z.array(z.object({id})).max(64).default([])});
const quoteShape=z.object({lines:z.array(line).min(1).max(50),subtotalCents:money,discountCents:money,taxableCents:money,
  taxCents:money,tipCents:money,totalCents:money,compLineIndex:z.number().int().min(0).max(49).optional()});
const requirement=z.object({ingredientId:z.string().uuid(),unit,quantity});
const modifierSource=z.object({id:z.string().uuid(),actorId:z.string().uuid(),status:z.literal('published'),version:z.literal(1),data:modifierRecipeDocument}).strict();
const plans=z.array(z.object({expected:z.object({itemId:id,variantId:id,quantity,recipeId:z.string().uuid(),recipeRevision:quantity,
    modifierRecipeId:z.string().uuid().optional(),modifierIds:z.array(id).min(1).max(64).optional()}),
  ingredients:z.array(requirement).min(1).max(25),modifierSource:modifierSource.nullable().optional()})).min(1).max(50);
const evidenceShape=z.array(requirement.extend({currentName:z.string().min(1).max(80).optional(),evidence:z.object({unit,netCents:money,netQuantity:quantity,sourceDateOK:z.literal(true),sourceRef:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/).optional(),purchaseDate:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()}).nullable()})).max(1250);

type CostPart={ingredientId:string;currentName:string|null;unit:z.infer<typeof unit>;quantity:number;costCents:string;netCents:number;netQuantity:number;sourceRef:string|null;purchaseDate:string|null};
type Group={itemId:string;variantId:string;name:string;variantName:string;quantity:number;revenue:bigint|null;cost:bigint|null;costComponents:CostPart[]|null;modifierIds?:string[]};
export type ItemTraceReceipt={quote:unknown;plans:unknown;components:unknown;coverage:string|null;paidCents:number;stationId?:string;menuId?:string;issuedAt?:Date|string};
const keyFor=(l:{itemId:string;variantId:string})=>l.itemId+':'+l.variantId;

// Floors are assigned first. The highest fractional remainders receive the leftover
// pennies, with a stable identifier tie-break; each ingredient's original rounded
// receipt cost is conserved exactly across every item that used it.
export function distributeCost(netCents:number,netQuantity:number,groups:Map<string,bigint>,quantity:number){
  const denominator=BigInt(netQuantity),net=BigInt(netCents);
  const total=estimateComponentCost({quantity,netCents,netQuantity});
  const weights=[...groups].map(([key,units])=>({key,floor:(units*net)/denominator,remainder:(units*net)%denominator}));
  let left=total-weights.reduce((sum,w)=>sum+w.floor,0n);
  if(left<0n||left>BigInt(weights.length))throw new Error('Cannot reconcile integer ingredient allocation');
  weights.sort((a,b)=>a.remainder===b.remainder?(a.key<b.key?-1:a.key>b.key?1:0):a.remainder>b.remainder?-1:1);
  return weights.map(row=>({key:row.key,cents:row.floor+(left>0n?(left--,1n):0n)}));
}

export function traceReceiptItems(input:ItemTraceReceipt,byConfiguration=false):{groups:Group[];tax:number;tip:number}|null{
  const parsed=quoteShape.safeParse(input.quote);
  if(!parsed.success)return null;
  const q=parsed.data;
  if(q.lines.reduce((sum,line)=>sum+line.lineCents,0)!==q.subtotalCents||q.subtotalCents-q.discountCents!==q.taxableCents||
    q.taxableCents+q.taxCents+q.tipCents!==q.totalCents||q.totalCents!==input.paidCents)return null;
  const configurationKey=(l:{itemId:string;variantId:string;modifiers?:{id:string}[];modifierIds?:string[]})=>byConfiguration?JSON.stringify([l.itemId,l.variantId,(l.modifiers?.map(m=>m.id)??l.modifierIds??[]).slice().sort()]):keyFor(l);
  const groups=new Map<string,Group>();
  for(const l of q.lines){
    const key=configurationKey(l), prior=groups.get(key);
    if(prior&&(prior.name!==l.name||prior.variantName!==l.variantName))return null;
    groups.set(key,{itemId:l.itemId,variantId:l.variantId,name:l.name,variantName:l.variantName,
      ...(byConfiguration?{modifierIds:l.modifiers.map(m=>m.id).sort()}:{}),quantity:(prior?.quantity??0)+l.quantity,revenue:(prior?.revenue??0n)+BigInt(l.lineCents),cost:null,costComponents:null});
  }
  if(q.compLineIndex!==undefined){
    const comp=q.lines[q.compLineIndex];
    if(!comp||comp.quantity!==1||q.discountCents<=0||q.discountCents!==comp.lineCents)return null;
    const group=groups.get(configurationKey(comp))!;group.revenue=(group.revenue??0n)-BigInt(q.discountCents);
  }else if(q.discountCents>0){
    if(groups.size===1){const group=[...groups.values()][0];group.revenue=(group.revenue??0n)-BigInt(q.discountCents);}
    else for(const g of groups.values())g.revenue=null;
  }
  const unavailable=()=>({groups:[...groups.values()],tax:q.taxCents,tip:q.tipCents});
  if(input.coverage!=='deducted')return unavailable();
  const frozen=plans.safeParse(input.plans),actual=evidenceShape.safeParse(input.components);
  if(!frozen.success||!actual.success||frozen.data.length!==q.lines.length||!actual.data.length)return unavailable();
  const required=new Map<string,{unit:z.infer<typeof unit>;parts:Map<string,bigint>}>();
  for(let index=0;index<q.lines.length;index++){
    const priced=q.lines[index], plan=frozen.data[index],key=configurationKey(priced);
    if(key!==configurationKey(plan.expected)||priced.quantity!==plan.expected.quantity||
      new Set(plan.ingredients.map(i=>i.ingredientId)).size!==plan.ingredients.length)return unavailable();
    const selected=priced.modifiers.map(m=>m.id).sort();
    if(new Set(selected).size!==selected.length)return unavailable();
    if(selected.length){
      const source=plan.modifierSource,expected=plan.expected;
      if(!source||expected.modifierRecipeId!==expected.recipeId||source.id!==expected.modifierRecipeId||
        source.actorId!==source.data.actorId||source.data.stationId!==input.stationId||source.data.menuId!==input.menuId||
        source.data.itemId!==priced.itemId||source.data.variantId!==priced.variantId||source.data.revision!==expected.recipeRevision||
        JSON.stringify(selected)!==JSON.stringify(expected.modifierIds)||JSON.stringify(selected)!==JSON.stringify(source.data.modifierIds)||
        input.issuedAt===undefined||!Number.isFinite(new Date(input.issuedAt).valueOf())||Date.parse(source.data.publishedAt)>new Date(input.issuedAt).valueOf()||
        source.data.ingredients.length!==plan.ingredients.length||source.data.ingredients.some(c=>!plan.ingredients.some(p=>p.ingredientId===c.ingredientId&&p.unit===c.unit&&p.quantity===c.quantity)))return unavailable();
    }else if(plan.expected.modifierRecipeId!==undefined||plan.expected.modifierIds!==undefined||plan.modifierSource)return unavailable();
    for(const component of plan.ingredients){
      const row=required.get(component.ingredientId)??{unit:component.unit,parts:new Map<string,bigint>()};
      if(row.unit!==component.unit)return unavailable();
      row.parts.set(key,(row.parts.get(key)??0n)+BigInt(component.quantity)*BigInt(priced.quantity));
      required.set(component.ingredientId,row);
    }
  }
  if(required.size!==actual.data.length||new Set(actual.data.map(row=>row.ingredientId)).size!==actual.data.length)return unavailable();
  const accumulated=new Map<string,bigint>(),parts=new Map<string,CostPart[]>();
  for(const row of actual.data){
    const need=required.get(row.ingredientId),basis=row.evidence;
    if(!need||!basis||need.unit!==basis.unit||row.unit!==need.unit||
      [...need.parts.values()].reduce((sum,value)=>sum+value,0n)!==BigInt(row.quantity))return unavailable();
    for(const part of distributeCost(basis.netCents,basis.netQuantity,need.parts,row.quantity)){
      accumulated.set(part.key,(accumulated.get(part.key)??0n)+part.cents);
      const current=parts.get(part.key)??[];current.push({ingredientId:row.ingredientId,currentName:row.currentName??null,unit:row.unit,quantity:Number(need.parts.get(part.key)),costCents:part.cents.toString(),
        netCents:basis.netCents,netQuantity:basis.netQuantity,sourceRef:basis.sourceRef??null,purchaseDate:basis.purchaseDate??null});parts.set(part.key,current);
    }
  }
  for(const [key,group] of groups){group.cost=accumulated.get(key)??null;group.costComponents=parts.get(key)??null;}
  return unavailable();
}

export const canShowItemContribution=(reviewed:boolean,refundCents:number|null,unknownReceipts:number)=>
  reviewed&&refundCents===0&&unknownReceipts===0;
