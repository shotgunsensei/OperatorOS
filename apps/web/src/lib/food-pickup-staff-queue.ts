export type FoodPickupStaffState='preparing'|'ready'|'collected'|'dismissed'|'refunded'|'drawer-closed'|'expired'|'unavailable';
export type FoodPickupStaffEntry={code:string;state:FoodPickupStaffState;waitingMinutes:number;canCollect:boolean;canDismiss:boolean};
export type FoodPickupStaffQueue={entries:FoodPickupStaffEntry[];truncated:boolean};
