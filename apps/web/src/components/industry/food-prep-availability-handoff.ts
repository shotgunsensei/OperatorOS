import type {FoodPrepIngredientPlan} from '@/lib/auth';
export type FoodPrepAvailabilityHandoff={stationId:string;menuId:string;observedAt:string;requestId:string;items:{itemId:string;name:string;ingredients:string[]}[]};
/** A recorded batch shortfall identifies configurations to investigate, never physical sellability. */
export function prepAvailabilityCandidates(plan:FoodPrepIngredientPlan):Omit<FoodPrepAvailabilityHandoff,'requestId'>|null{
  if(plan.status==='coverage_unknown'||!plan.basis||!Number.isFinite(Date.parse(plan.observedAt))||plan.lines.some(l=>l.status!=='covered'||!l.components?.length))return null;
  const ingredients=new Map(plan.ingredients.map(i=>[i.ingredientId,i]));
  if(ingredients.size!==plan.ingredients.length)return null;
  const totals=new Map<string,number>();
  const candidates=new Map<string,{itemId:string;name:string;ingredients:string[]}>();
  for(const line of plan.lines){
    const seen=new Set<string>();
    for(const component of line.components??[]){
      const item=ingredients.get(component.ingredientId),quantity=component.quantity*line.quantity;
      if(!item||seen.has(component.ingredientId)||item.unit!==component.unit||!Number.isSafeInteger(quantity)||quantity<=0)return null;
      seen.add(component.ingredientId);
      const combined=(totals.get(component.ingredientId)??0)+quantity;
      if(!Number.isSafeInteger(combined)||combined>999999999)return null;
      totals.set(component.ingredientId,combined);
      if(item.shortage!==null&&item.shortage>0){
        const target=candidates.get(line.itemId)??{itemId:line.itemId,name:line.name,ingredients:[]};
        if(target.name!==line.name)return null;
        if(!target.ingredients.includes(item.name))target.ingredients.push(item.name);
        candidates.set(line.itemId,target);
      }
    }
  }
  if(totals.size!==ingredients.size||[...ingredients.values()].some(i=>totals.get(i.ingredientId)!==i.required||i.shortage!==(i.onHand===null?null:Math.max(0,i.required-i.onHand))))return null;
  return candidates.size?{stationId:plan.stationId,menuId:plan.menuId,observedAt:plan.observedAt,items:[...candidates.values()]}:null;
}
