type CurrentStock={name:string;unit:string;onHand:number|null;lowStockAt:number|null};
type PriorTarget={status:string;ingredientLabel:string;unit:string;targetQuantity:number;reviewId?:string|null;reviewedAt?:string|null};

export function previousReviewedReorderTarget(stock:CurrentStock,worksheets:readonly PriorTarget[]){
  const numberInRange=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=999_999_999;
  const {onHand,lowStockAt}=stock;
  if(!numberInRange(lowStockAt)||!numberInRange(onHand)||onHand>lowStockAt)return null;
  let latest=-Infinity;
  const targets=new Set<number>();
  for(const row of worksheets){
    const time=typeof row.reviewedAt==='string'?Date.parse(row.reviewedAt):NaN;
    if(row.status!=='reviewed'||row.ingredientLabel!==stock.name||row.unit!==stock.unit||!row.reviewId||
      !Number.isFinite(time)||!numberInRange(row.targetQuantity)||time<latest)continue;
    if(time>latest){latest=time;targets.clear();}
    targets.add(row.targetQuantity);
  }
  const value=[...targets][0];
  return targets.size===1&&value>lowStockAt?value:null;
}
