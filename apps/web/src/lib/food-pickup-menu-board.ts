import type {FoodPickupMenuReview} from './auth';
type Inactive=Exclude<FoodPickupMenuReview['status'],'reviewed'|'candidate'>|'overlapping_review';
type Menu=NonNullable<FoodPickupMenuReview['menu']>;
export type PickupMenuBoard={planRevision:number}&(
  {status:Inactive;now:null;service:null}
  |{status:'in_reviewed_window'|'upcoming_reviewed_window';observedAt:string;
    now:{id:string;effectiveAt:string;items:(Menu['items'][number]&{soldOut:boolean;physicalCount:{units:number;at:string}|null})[]}|null;
    service:Menu&{start:string;end:string;reviewedAt:string}}
);
