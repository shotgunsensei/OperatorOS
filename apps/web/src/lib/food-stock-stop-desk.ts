export type StopStockCount={itemId:string;itemName:string;menuId:string;planRevision:number;countRevision:number;units:number;countAt:string};
export type StopStockPlan={id:string;menuId:string;itemId:string;planRevision:number;countRevision:number;quantity:number;date:string;countAt:string};
export type StopStockTicket={drawerId:string;orderId:string;orderVersion:number;capId:string;itemId:string;
  units:number;allocationRevision:number|null;localStart:string|null;claimId:string|null;canClaim:boolean;canRelease:boolean};
export type StopStockDesk={stopId:string;stationId:string;planRevision:number;date:string;status:'planning_only'|'plan_unavailable'|'too_many';
  candidates:StopStockCount[];plans:StopStockPlan[];blockedCaps:StopStockPlan[];tickets:StopStockTicket[];truncated:boolean};
export type StopStockReplan={prior:StopStockPlan;basisDigest:string;currentPlanRevision:number;reviewedMenuId:string|null;
  latestObservedCount:{revision:number;units:number;countAt:string;markedSoldOut:boolean}|null;
  outstanding:{total:string;units:string;held:string;paidOrTendered:string;other:string};reasons:string[];successorSupported:false};
export type StopStockReview={menuId:string;itemId:string;planRevision:number;countRevision:number;quantity:number;internalOnly:true};
export type StopStockAction={action:'claim';capId:string;orderVersion:number;allocationRevision:number}
  |{action:'release';capId:string;orderVersion:number;claimId:string};
export type StopStockReceipt={id:string;capId:string;action:'claim'|'release';orderVersion:number;allocationRevision:number;
  claimId:string|null;quantity:number;drawerId:string;orderId:string;stopId:string;stationId:string;recordedAt:string;planningOnly:true};
