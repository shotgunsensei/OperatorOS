export type FoodPickupStaffState='preparing'|'ready'|'collected'|'dismissed'|'refunded'|'drawer-closed'|'expired'|'unavailable';
export type FoodPickupStaffEntry={code:string;state:FoodPickupStaffState;waitingMinutes:number;canCollect:boolean;canDismiss:boolean};
export type FoodPickupStaffQueue={entries:FoodPickupStaffEntry[];truncated:boolean};

export type FoodPickupBatchInput={expectedActorId:string;entries:{code:string;action:'collected'|'dismissed';commandId:string;physicallyChecked:true}[]};
export type FoodPickupBatchReceipt={id:string;stationId:string;actorId:string;entries:FoodPickupBatchInput['entries'];dispositions:{code:string;action:'collected'|'dismissed'}[]};
