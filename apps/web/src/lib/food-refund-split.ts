type Categories={itemsCents:number;taxCents:number;tipCents:number};
export type FoodRefundSplitInput=Categories&{expectedRefundCents:number;sourceDate:string;sourceRef:string;evidenceConfirmed:true};
export type FoodRefundSplit={receiptId:string;refundId:string;amountCents:number;original:Categories;evidenceOnly:true;
  classifiedCount:number;refundCount:number;allRefundCategories:Categories|null;
  split:(Categories&{refundId:string;amountCents:number;sourceDate:string;sourceRef:string;recordedAt:string})|null};
