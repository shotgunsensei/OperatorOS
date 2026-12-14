type CostBasis={quantity:number;netCents:number;netQuantity:number};
const isWhole=(value:number,min:number)=>Number.isSafeInteger(value)&&value>=min&&value<=999_999_999;

/** Extended ingredient cost rounded half-up once; never round a unit price first. */
export function estimateComponentCost(input:CostBasis):bigint {
  if(!isWhole(input.quantity,1)||!isWhole(input.netQuantity,1)||!isWhole(input.netCents,0))throw new Error('Invalid cost basis');
  const net=BigInt(input.netCents)*BigInt(input.quantity),units=BigInt(input.netQuantity);
  return (2n*net+units)/(2n*units);
}
