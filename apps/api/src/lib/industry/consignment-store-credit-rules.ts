export const creditCap=1000000;
export const historyCap=250;
export const code=(value:unknown):value is string=>typeof value==='string'&&/^CR-[0-9A-F]{16}$/.test(value);
export const uuid=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
type Kind='issue'|'redeem'|'reverse';
const reasons={issue:['approved_adjustment'],redeem:['external_credit_use'],reverse:['recording_error']} as const;
export type Command={kind:Kind;reference:string;cents:number;originalId:string|null;revision:number;reason:string;reviewed:true};
export type Entry={id:string;kind:Kind;reference:string;cents:number;delta:number;originalId:string|null;reason:string;revision:number;recordedAt:string};
export function parseCommand(input:unknown):Command|null{
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==7)return null;
 const {kind,reference,cents,originalId,revision,reason,reviewed}=input as Record<string,unknown>;
 if((kind!=='issue'&&kind!=='redeem'&&kind!=='reverse')||!uuid(reference)||typeof cents!=='number'||!Number.isInteger(cents)||
 cents<1||cents>creditCap||typeof revision!=='number'||!Number.isInteger(revision)||revision<0||revision>=historyCap||
 typeof reason!=='string'||!(reasons[kind] as readonly string[]).includes(reason)||reviewed!==true||
 (kind==='reverse'?!uuid(originalId):originalId!==null))return null;
 return {kind,reference,cents,originalId:originalId as string|null,revision,reason,reviewed};
}
export function nextCredit(entries:Entry[],command:Command){
 const balance=entries.reduce((sum,row)=>sum+row.delta,0);
 if(command.revision!==entries.length||entries.length>=historyCap)return null;
 let delta=command.kind==='redeem'?-command.cents:command.cents;
 if(command.kind==='reverse'){
   const original=entries.find(row=>row.id===command.originalId);
   if(!original||original.kind==='reverse'||original.cents!==command.cents||
     entries.some(row=>row.originalId===original.id)||(original.kind==='issue'&&original!==entries.at(-1)))return null;
   delta=-original.delta;
 }
 return balance+delta<0||balance+delta>creditCap?null:{delta,balance:balance+delta,revision:entries.length+1};
}
