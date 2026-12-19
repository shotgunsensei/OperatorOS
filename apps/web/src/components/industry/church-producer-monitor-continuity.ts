type HoldBasis={reason:string;recordedAt:number};
type CueBasis={id:string;revision:number};
export type MonitorBasis={serviceRevision:number;controlRevision:number;verifiedAt:number;current:CueBasis;next:CueBasis|null;held:boolean;hold?:HoldBasis};
function sameCue(a:CueBasis|null,b:CueBasis|null){
  return a===null?b===null:!!b&&a.id===b.id&&a.revision===b.revision;
}
export function continuous(previous:MonitorBasis|null,next:MonitorBasis){
  if(!previous)return true;
  if(next.serviceRevision<previous.serviceRevision||next.controlRevision<previous.controlRevision||
    next.verifiedAt<previous.verifiedAt)return false;
  if(next.controlRevision===previous.controlRevision&&sameCue(previous.current,next.current)&&previous.hold&&next.hold&&
    (previous.hold.reason!==next.hold.reason||previous.hold.recordedAt!==next.hold.recordedAt))return false;
  if(next.serviceRevision!==previous.serviceRevision||next.controlRevision!==previous.controlRevision)return true;
  return sameCue(previous.current,next.current)&&sameCue(previous.next,next.next)&&previous.held===next.held;
}

// A temporarily incomplete receipt must not overwrite the comparison basis for this hold.
export function rememberMonitorBasis(previous:MonitorBasis|null,next:MonitorBasis):MonitorBasis{
  if(!next.hold&&next.held&&previous?.hold&&next.controlRevision===previous.controlRevision&&
    sameCue(previous.current,next.current))return {...next,hold:previous.hold};
  return next;
}
