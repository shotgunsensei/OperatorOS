import type {FoodRegisterCashResult} from '@/lib/auth';
export type CashSplitBasis={id:string;version:number;remainingCents:number};
export type CashSplitPlan={orderId:string;expectedVersion:number;shares:number[];next:number;invalid:boolean};
export function makeCashSplitPlan(ticket:CashSplitBasis,parties:number):CashSplitPlan|null{
  const total=ticket.remainingCents;
  if(!Number.isSafeInteger(total)||total<parties||total>999999999||!Number.isInteger(parties)||parties<2||parties>12||!Number.isSafeInteger(ticket.version)||ticket.version<1)return null;
  const base=Math.floor(total/parties),extra=total%parties;
  return {orderId:ticket.id,expectedVersion:ticket.version,shares:Array.from({length:parties},(_,i)=>base+(i<extra?1:0)),next:0,invalid:false};
}
export function cashSplitMatches(plan:CashSplitPlan,ticket:CashSplitBasis){
  return !plan.invalid&&plan.orderId===ticket.id&&plan.expectedVersion===ticket.version&&plan.next>=0&&plan.next<plan.shares.length&&plan.shares.slice(plan.next).reduce((a,b)=>a+b,0)===ticket.remainingCents;
}
/** Called only after the existing signed cash result and final receipt (when applicable) were verified. */
export function advanceCashSplitPlan(plan:CashSplitPlan|null,result:FoodRegisterCashResult):CashSplitPlan|null{
  if(!plan||plan.orderId!==result.orderId)return plan;
  if(!result.remainingCents)return null;
  if(plan.invalid||result.version!==plan.expectedVersion+1||result.appliedCents!==plan.shares[plan.next]||result.remainingCents!==plan.shares.slice(plan.next+1).reduce((a,b)=>a+b,0))return {...plan,invalid:true};
  return {...plan,expectedVersion:result.version,next:plan.next+1};
}
