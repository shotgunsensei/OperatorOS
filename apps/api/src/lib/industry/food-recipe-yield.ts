type Ingredient={ingredientId:string;quantity:number};
const max=999_999_999;
export function normalizeFoodRecipeBatch(lines:readonly Ingredient[],batchYield:number):Ingredient[]|null{
  if(!Number.isSafeInteger(batchYield)||batchYield<1||batchYield>1000||!lines.length||lines.length>25)return null;
  if(lines.some(line=>!Number.isSafeInteger(line.quantity)||line.quantity<1||line.quantity>max||line.quantity%batchYield!==0))return null;
  return lines.map(({ingredientId,quantity})=>({ingredientId,quantity:quantity/batchYield}));
}
