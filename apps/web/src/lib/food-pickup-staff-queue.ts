export type FoodPickupStaffState='preparing'|'ready'|'collected'|'dismissed'|'refunded'|'drawer-closed'|'expired'|'unavailable';
export type FoodPickupRemovalReason='customer_no_show'|'customer_declined'|'staff_verified_no_handoff';
export type FoodPickupRemovalInput={expectedActorId:string;expectedState:'ready'|'preparing'|'refunded'|'drawer-closed'|'expired';reason:FoodPickupRemovalReason;confirmedNotHandedOff:true};
export type FoodPickupRemovalReceipt={commandId:string;stationId:string;actorId:string;code:string;input:FoodPickupRemovalInput;action:'dismissed';recordedAt:string};
export type FoodPickupStaffEntry={code:string;state:FoodPickupStaffState;waitingMinutes:number;canCollect:boolean;canDismiss:boolean;removalReason?:FoodPickupRemovalReason};
export type FoodPickupStaffQueue={entries:FoodPickupStaffEntry[];truncated:boolean};

export type FoodPickupBatchInput={expectedActorId:string;entries:{code:string;action:'collected'|'dismissed';commandId:string;physicallyChecked:true}[]};
export type FoodPickupBatchReceipt={id:string;stationId:string;actorId:string;entries:FoodPickupBatchInput['entries'];dispositions:{code:string;action:'collected'|'dismissed'}[]};
