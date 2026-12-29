type Payload={code?:string;status?:number;providerActionConfirmed?:boolean;verification?:{
  status?:string;alreadyVerified?:boolean;verificationId?:string;expiresAt?:string;verifiedAt?:string;attemptsRemaining?:number;
}};
export const validTransferCode=(code:string)=>/^\d{4,10}$/.test(code);
export function transferVerificationResult(value:unknown,action:'start'|'check',now=Date.now()):string {
  const p=value as Payload|null,v=p?.verification;
  if(v?.status==='approved'&&v.alreadyVerified===true)
    return 'This destination is already verified. Refreshing its saved status.';
  if(action==='check'&&v?.status==='approved'&&p?.providerActionConfirmed===true&&
    typeof v.verificationId==='string'&&v.verificationId.length&&Number.isFinite(Date.parse(v.verifiedAt??'')))
    return 'The provider confirmed the code. Refreshing the saved destination.';
  if(action==='start'&&v?.status==='pending'&&p?.providerActionConfirmed===true&&
    typeof v.verificationId==='string'&&v.verificationId.length&&Date.parse(v.expiresAt??'')>now)
    return 'A verification challenge is pending until '+new Date(v.expiresAt!).toLocaleTimeString()+'. SMS delivery is not confirmed. Send code may return the existing challenge rather than sending another text; wait until it expires if the code never arrives.';
  throw new Error('The verification response could not be confirmed. Refresh the destination before trying again.');
}
export function transferVerificationError(value:unknown):{message:string;clearCode:boolean} {
  const p=value as Payload|null;
  if(p?.code==='TWILIO_VERIFY_AUTH_REQUIRED')
    return {message:'Twilio rejected the verification credentials or permissions. No SMS delivery or code approval is confirmed. Ask OperatorOS support to review the Verify service connection before trying again.',clearCode:false};
  if(p?.code==='TWILIO_VERIFY_NOT_CONFIGURED'||p?.status===503)
    return {message:'Twilio Verify is not available. Support needs to check the verification service and credentials before a text can be requested.',clearCode:false};
  if(['CALLCOMMAND_TRANSFER_VERIFICATION_EXPIRED','CALLCOMMAND_TRANSFER_VERIFICATION_NOT_PENDING','CALLCOMMAND_TRANSFER_VERIFICATION_DESTINATION_CHANGED'].includes(p?.code??''))
    return {message:'There is no current usable challenge. Request a new verification code for this destination.',clearCode:true};
  if(p?.verification?.status==='failed'&&p.verification.attemptsRemaining===0)
    return {message:'The verification attempt limit was reached. Request a new challenge before trying again.',clearCode:true};
  if(p?.verification?.status==='pending'&&Number.isInteger(p.verification.attemptsRemaining))
    return {message:'The code was not approved. '+p.verification.attemptsRemaining+' attempts remaining.',clearCode:true};
  if(p?.status===502||p?.verification?.status==='failed')
    return {message:'The provider did not accept the verification request. No SMS delivery is confirmed. Check provider setup before retrying.',clearCode:true};
  return {message:'Verification could not be confirmed. Refresh this destination before trying again.',clearCode:false};
}

type TargetVerification={kind?:unknown;status?:unknown;verification?:{status?:unknown;expiresAt?:unknown;attemptsRemaining?:unknown}};
type VerificationView={label:string;detail:string;send:boolean;check:boolean;expiresAt:number|null;good:boolean};
/** The saved workspace is authoritative about the current challenge. Elapsed
 * time can only make a challenge unusable, not assert delivery or approval. */
export function transferVerificationView(value:TargetVerification,now=Date.now()):VerificationView {
  const view=(label:string,detail:string,send=false,check=false,expiresAt:number|null=null,good=false)=>({label,detail,send,check,expiresAt,good});
  if(value.kind==='external'&&value.status==='archived')return view('Retired','This destination is not eligible for future transfers. Historical verification is retained.');
  if(value.kind!=='external'||value.status!=='active')return view('No SMS verification','Only active external phone destinations use SMS verification.');
  const v=value.verification;
  if(v?.status==='verified')return view('Verified','The provider previously confirmed this saved destination.',false,false,null,true);
  if(v?.status==='pending'){
    const expires=typeof v.expiresAt==='string'?Date.parse(v.expiresAt):NaN;
    const attempts=v.attemptsRemaining;
    if(!Number.isFinite(expires)||typeof attempts!=='number'||!Number.isInteger(attempts)||attempts<1||attempts>5)
      return view('Status unconfirmed','Refresh the workspace before requesting or checking a code.');
    if(expires<=now)return view('Code expired','The prior challenge expired. Request a new code when ready.',true);
    return view('Code pending','Enter the code if received by '+new Date(expires).toLocaleTimeString()+'. '+attempts+' attempts remaining. SMS delivery is not confirmed. If no text arrives, wait for expiry before requesting a new code.',false,true,expires);
  }
  if(v?.status==='expired')return view('Code expired','The prior challenge expired. Request a new code when ready.',true);
  if(v?.status==='failed')return view('Previous challenge failed','No successful verification is saved. If no text arrives, ask OperatorOS support to review Twilio Verify before retrying.',true);
  if(v?.status==='destination_changed')return view('Destination changed','The prior challenge does not apply to this phone. Request a new code.',true);
  if(v?.status==='not_started')return view('Not verified','Send a code to start verification. The number cannot receive live transfers until verified.',true);
  return view('Status unconfirmed','Refresh the workspace before requesting or checking a code.');
}
