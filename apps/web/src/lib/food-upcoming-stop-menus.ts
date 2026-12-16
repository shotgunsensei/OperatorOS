export type UpcomingStopMenuStatus='reviewed'|'unreviewed'|'plan_changed'|'paused'|'plan_unavailable'|'awaiting_review'|
  'ambiguous_time'|'ended'|'review_window_closed'|'schedule_changed'|'no_single_menu'|'overlapping_review';
export type UpcomingStopMenus={stationId:string;stationLabel:string;from:string;to:string;truncated:boolean;
  entries:{stopId:string;title:string;date:string;localStart:string;planRevision:number;timezone:string;priorReviewMenuId:string|null;
    status:UpcomingStopMenuStatus;candidateMenuId?:string;window:{start:string;end:string}|null;
    menu:{id:string;label:string;itemCount:number;reviewedAt:string|null}|null}[]};
