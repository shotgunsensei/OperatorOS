type Row=Record<string,any>;
export type SetupSelection={tenant:string;phone:string;profileId:string;flowId:string;monthlyAmountCents:number;idempotencyKey:string};
const states=new Set(['selected','awaiting_payment','provisioning','attention','ready']);
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const text=(v:unknown):v is string=>typeof v==='string'&&!!v.trim();
const cents=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0?v:typeof v==='string'&&/^\d+$/.test(v)&&Number.isSafeInteger(Number(v))?Number(v):null;
const stamp=(v:unknown)=>typeof v==='string'&&Number.isFinite(Date.parse(v));
export function setupSelectionStorageKey(actor:string,tenant:string):string{
 if(!text(actor)||!text(tenant))throw new Error('Signed setup identity is unavailable.');
 return 'callcommand:setup-selection:'+JSON.stringify([actor,tenant]);
}
export function readSetupSelectionMarker(value:string|null,actor:string,tenant:string):SetupSelection|null{
 setupSelectionStorageKey(actor,tenant);
 if(value===null)return null;
 const marker:unknown=JSON.parse(value);
 if(!marker||typeof marker!=='object'||Array.isArray(marker))throw new Error('Saved selection could not be verified.');
 const row=marker as Row;
 if(row.actor!==actor||row.tenant!==tenant||!text(row.phone)||!/^\+1[2-9]\d{9}$/.test(row.phone)||!text(row.profileId)||!text(row.flowId)||
  typeof row.monthlyAmountCents!=='number'||cents(row.monthlyAmountCents)===null||!text(row.idempotencyKey)||!/^setup:[A-Za-z0-9._-]{8,180}$/.test(row.idempotencyKey))
   throw new Error('Saved selection could not be verified.');
 return {tenant,phone:row.phone,profileId:row.profileId,flowId:row.flowId,monthlyAmountCents:row.monthlyAmountCents,idempotencyKey:row.idempotencyKey};
}
export function exactSetupOrder(order:Row|null|undefined,tenant:string,id?:string,selection?:SetupSelection):boolean{
 if(!order||order.tenantId!==tenant||!text(order.id)||!uuid.test(order.id)||(id!==undefined&&order.id!==id)||
   !text(order.phone)||!/^\+1[2-9]\d{9}$/.test(order.phone)||!text(order.profileId)||!text(order.flowId)||
   !text(order.idempotencyKey)||cents(order.monthlyAmountCents)===null||!states.has(order.status)||
   ((order.status==='ready'||order.status==='attention')&&!text(order.channelId)))return false;
 return !selection||(selection.tenant===tenant&&selection.phone===order.phone&&selection.profileId===order.profileId&&selection.flowId===order.flowId&&
   selection.monthlyAmountCents===cents(order.monthlyAmountCents)&&selection.idempotencyKey===order.idempotencyKey);
}
export type SetupPreflight = {
 setupOrderId:string; checkedAt:string; currentMonthlyAmountCents:number;
 selection:'current'|'expired'|'already_in_progress'; price:'matches'|'changed'; assignment:'current'|'needs_review';
 voice:'configured'|'needs_review'; callback:'canonical'|'needs_review'; inventory:'listed'|'not_listed'|'unavailable'|'not_checked';
};
export function exactSetupPreflight(value:Row|null|undefined,order:Row,tenant:string):SetupPreflight|null {
 if(!exactSetupOrder(order,tenant)||!value||value.tenantId!==tenant||value.setupOrderId!==order.id||value.phone!==order.phone||
   value.profileId!==order.profileId||value.flowId!==order.flowId||value.savedMonthlyAmountCents!==cents(order.monthlyAmountCents)||
   typeof value.currentMonthlyAmountCents!=='number'||cents(value.currentMonthlyAmountCents)===null||
   value.price!==(value.currentMonthlyAmountCents===value.savedMonthlyAmountCents?'matches':'changed')||!stamp(value.checkedAt)||
   !['current','expired','already_in_progress'].includes(value.selection)||!['current','needs_review'].includes(value.assignment)||
   !['configured','needs_review'].includes(value.voice)||!['canonical','needs_review'].includes(value.callback)||
   !['listed','not_listed','unavailable','not_checked'].includes(value.inventory)||
   ((value.selection!=='current'||value.price!=='matches'||value.assignment!=='current')&&value.inventory!=='not_checked')||
   value.changed!==false||value.availabilityNotReserved!==true||value.readyForLiveCalls!==false)return null;
 return {setupOrderId:order.id,checkedAt:value.checkedAt,currentMonthlyAmountCents:value.currentMonthlyAmountCents,
   selection:value.selection,price:value.price,assignment:value.assignment,voice:value.voice,callback:value.callback,inventory:value.inventory};
}
export function exactContinuedOrder(before:Row,result:Row,after:Row|null|undefined,tenant:string):boolean{
 if(!exactSetupOrder(before,tenant)||!exactSetupOrder(after,tenant,before.id,{
  tenant,phone:before.phone,profileId:before.profileId,flowId:before.flowId,monthlyAmountCents:cents(before.monthlyAmountCents)!,idempotencyKey:before.idempotencyKey,
 })||!after||!result||!states.has(result.state)||result.state==='selected'||after.status!==result.state||
   (before.channelId&&after.channelId!==before.channelId)||(result.channelId??null)!==(after.channelId??null))return false;
 return result.checkoutUrl==null||result.checkoutUrl===''||(result.state==='awaiting_payment'&&typeof result.checkoutUrl==='string'&&result.checkoutUrl.startsWith('https://'));
}
export function setupActivationFacts(order:Row|null|undefined,channel:Row|null|undefined,realtimeConfigured:boolean,now=Date.now()){
 const exactChannel=!!order&&!!channel&&text(order.channelId)&&channel.id===order.channelId&&channel.dialNumber===order.phone&&(channel.phoneE164===undefined||channel.phoneE164===order.phone);
 const assignmentMatches=exactChannel&&channel?.profileId===order?.profileId&&channel?.activeFlowId===order?.flowId;
 const profileReady=assignmentMatches&&channel?.profileReady===true;
 const workflowReady=assignmentMatches&&channel?.workflowReady===true;
 const providerReady=exactChannel&&channel?.providerReady===true&&channel?.providerNumberStatus==='active'&&stamp(channel?.providerVerifiedAt);
 const routingReady=exactChannel&&text(channel?.routingMode)&&channel?.routingMode!=='msp'&&channel?.healthStatus==='healthy'&&stamp(channel?.healthCheckedAt)&&
   channel?.lifecycleState==='ACTIVE'&&channel?.status!=='archived';
 const billingReady=exactChannel&&(['included','active'].includes(channel?.billingStatus)||
   (channel?.billingStatus==='grace_period'&&stamp(channel?.billingGraceExpiresAt)&&Date.parse(channel?.billingGraceExpiresAt)>now));
 const canRepair=assignmentMatches&&text(channel?.routingMode)&&channel?.routingMode!=='msp'&&channel?.status!=='archived'&&channel?.lifecycleState!=='RELEASED';
 return {exactChannel,assignmentMatches,profileReady,workflowReady,providerReady,routingReady,billingReady,canRepair,
   canActivate:exactChannel&&profileReady&&workflowReady&&providerReady&&routingReady&&billingReady&&realtimeConfigured};
}
export function exactActivationReceipt(result:Row|null|undefined,channelId:string):boolean{
 return !!result&&result.activationChannelId===channelId&&result.runtime?.realtimeEnabled===true;
}
export function readSavedSetup(result:Row|null|undefined,tenant:string,expected?:Row):Row|null{
 if(!tenant||!result||!Object.hasOwn(result,'order'))throw new Error('Saved setup could not be verified.');
 if(expected){
  if(!exactSetupOrder(result.order,tenant,expected.id,{
   tenant,phone:expected.phone,profileId:expected.profileId,flowId:expected.flowId,monthlyAmountCents:Number(expected.monthlyAmountCents),idempotencyKey:expected.idempotencyKey,
  }))throw new Error('The exact saved setup could not be verified.');
 }else if(result.order!==null&&!exactSetupOrder(result.order,tenant))throw new Error('Saved setup could not be verified.');
 return result.order;
}
export function readOriginalSetupSelection(result:Row|null|undefined,selection:SetupSelection,tenant:string):Row|null{
 if(selection.tenant!==tenant||!result||!Object.hasOwn(result,'order'))throw new Error('The original setup selection could not be verified.');
 if(result.order===null)return null;
 if(!exactSetupOrder(result.order,tenant,undefined,selection))throw new Error('The original setup selection did not match your reviewed number, receptionist, workflow or price.');
 return result.order;
}
export function voiceReadiness(commercial:Row|null|undefined):'ready'|'unconfigured'|'unverified'{
 const state=commercial?.readiness?.realtimeConfigured;
 return state===true?'ready':state===false?'unconfigured':'unverified';
}

// The managed-number server uses the first non-disabled/non-revoked tenant
// Twilio account, otherwise it needs the platform parent connection. A known
// missing parent is not the same as an unconfigured OpenAI Realtime service.
// Credential presence is not a live carrier authorization or ownership check.
export function setupParentConnectionUnavailable(commercial:Row|null|undefined):boolean{
 return commercial?.provider?.runtimeCredentialAvailable===false&&Array.isArray(commercial.providerAccounts)
  &&!commercial.providerAccounts.some((account:Row)=>account?.provider==='twilio'&&!['disabled','revoked'].includes(account.status));
}

// The database's clock and exact setup-key carrier record control expiry. A
// retained carrier-order record is not ownership, but can still require recovery
// after the original selection deadline. Never treat it as a fresh purchase.
export function setupSelectionDeadlineBlocked(order:Row|null|undefined):boolean{
 return !!order&&!order.channelId&&order.providerOrderExists!==true&&
  (order.lastErrorCode==='CALLCOMMAND_SETUP_EXPIRED'||(order.providerOrderExists===false&&order.selectionExpired===true));
}

type CommercialNumberSearch={country:string;numberType:string;areaCode?:string;locality?:string;region?:string;postalCode?:string;contains?:string};
function commercialSearchScope(search:CommercialNumberSearch,tenant:string|null){
 if(!tenant||search.country!=='US'||!['local','toll_free'].includes(search.numberType))return null;
 return JSON.stringify([tenant,search.country,search.numberType,search.areaCode??'',search.locality??'',search.region??'',search.postalCode??'',search.contains??'']);
}
function validCommercialNumber(item:Row,search:CommercialNumberSearch){
 const phone=item?.phoneE164;
 return typeof phone==='string'&&/^\+1[2-9]\d{9}$/.test(phone)&&
   item.isoCountry==='US'&&item.numberType===search.numberType&&item.capabilities?.voice===true&&
   (item.phone===undefined||item.phone===phone)&&(item.number===undefined||item.number===phone)&&
   (search.numberType!=='local'||!search.areaCode||phone.slice(2,5)===search.areaCode);
}
export function commercialNumberOffers(result:Row,search:CommercialNumberSearch,tenant:string|null,requestKey:string):Row[]{
 const scope=commercialSearchScope(search,tenant);
 const invalid=()=>new Error('CallCommand could not verify the numbers for this organization and search. Search again. No number was purchased.');
 if(!scope||!requestKey||!Array.isArray(result?.numbers)||result.numbers.length>50)throw invalid();
 const seen=new Set<string>();
 return result.numbers.map((item:Row)=>{
  if(!validCommercialNumber(item,search)||seen.has(item.phoneE164))throw invalid();
  seen.add(item.phoneE164);
  return {...item,offerScope:scope,offerPhone:item.phoneE164,uiIdempotencyKey:'commercial-number:'+requestKey+':'+item.phoneE164};
 });
}
export function commercialOfferCurrent(item:Row,search:CommercialNumberSearch,tenant:string|null):boolean{
 const scope=commercialSearchScope(search,tenant);
 return !!scope&&item?.offerScope===scope&&item.offerPhone===item.phoneE164&&validCommercialNumber(item,search)&&
   typeof item.uiIdempotencyKey==='string'&&item.uiIdempotencyKey.endsWith(':'+item.phoneE164);
}


export function numberSearchMessage(error:unknown):string{
 const detail=error as Row|undefined;
 if(['CALLCOMMAND_TENANT_TELEPHONY_CONNECTION_REQUIRED','CALLCOMMAND_TWILIO_PARENT_UNAVAILABLE',
     'CALLCOMMAND_TENANT_TELEPHONY_CREDENTIAL_MISSING','CALLCOMMAND_TENANT_TELEPHONY_CREDENTIAL_INVALID',
     'PROVIDER_SEARCH_AUTH_REQUIRED'].includes(detail?.code)){
  return 'OperatorOS support needs to check the Twilio connection before you can search for numbers. Your receptionist settings are saved.';
 }
 if(detail?.code==='PROVIDER_SEARCH_RATE_LIMITED'||detail?.status===429)return 'Number search has too many requests right now. Wait a moment, then search again. No number was purchased.';
 if(detail?.code==='PROVIDER_SEARCH_FILTER_REJECTED'||detail?.code==='INVALID_INPUT')return 'The number inventory did not accept this search. Try fewer filters, or search all US numbers. If it keeps failing, contact OperatorOS support. No number was purchased.';
 if(detail?.status===401||detail?.status===403)return 'Sign in again with an organization administrator account to search for numbers.';
 if(detail?.status===503)return 'Number search is temporarily unavailable. Try again later. No number was purchased.';
 return error instanceof Error&&(error.message.startsWith('CallCommand could not verify')||error.message.startsWith('The organization changed'))?error.message
  :'Number search could not be completed. Try again. If it keeps failing, contact OperatorOS support. No number was purchased.';
}

export function commercialProvisionState(result:Row|null|undefined,expected:{tenant:string;phone:string;idempotencyKey:string}):'pending'|'acquired'|'unverified'{
 const receipt=result?.receipt;
 if(!receipt||receipt.tenantId!==expected.tenant||receipt.phone!==expected.phone||receipt.idempotencyKey!==expected.idempotencyKey||!text(receipt.orderId))return 'unverified';
 if(receipt.state==='pending'&&receipt.channelId===null&&result?.providerActionConfirmed===false)return 'pending';
 if(receipt.state==='acquired'&&text(receipt.channelId)&&result?.channel?.id===receipt.channelId&&
   result.providerActionConfirmed===true&&result.readyForLiveCalls===false&&text(result.lifecycleState))return 'acquired';
 return 'unverified';
}

/** A lost provider response is a review state, not permission to buy again. */
export function setupNeedsProviderReview(order:Row|null|undefined):boolean{
 return !!order&&!order.channelId&&['CALLCOMMAND_NUMBER_RECONCILIATION_REQUIRED','CALLCOMMAND_NUMBER_ORDER_PENDING_REVIEW'].includes(order.lastErrorCode);
}

export function exactSetupOwnershipReview(result:Row|null|undefined,order:Row|null|undefined,tenant:string):'confirmed'|'unconfirmed'|'unavailable'|'unverified'{
 if(!order||order.tenantId!==tenant||result?.tenantId!==tenant||result.setupOrderId!==order.id||result.phone!==order.phone||
   !text(result.numberOrderId)||result.changed!==false||result.readyForLiveCalls!==false)return 'unverified';
 return ['confirmed','unconfirmed','unavailable'].includes(result.ownership)?result.ownership:'unverified';
}

export function exactRecoveredSetup(before:Row,result:Row|null|undefined,after:Row|null|undefined,tenant:string,numberOrderId:string):boolean{
 return setupNeedsProviderReview(before)&&!!result&&result.tenantId===tenant&&result.setupOrderId===before.id
   &&result.numberOrderId===numberOrderId&&result.phone===before.phone&&result.readyForLiveCalls===false
   &&typeof result.duplicate==='boolean'&&result.state==='attention'&&text(result.channelId)
   &&exactContinuedOrder(before,result,after,tenant)&&after?.lastErrorCode==='NUMBER_RECOVERED_REPAIR_REQUIRED';
}

export function exactRepairedSetup(before:Row,result:Row|null|undefined,after:Row|null|undefined,tenant:string):boolean{
 if(!result||result.tenantId!==tenant||result.channelId!==before.channelId||result.phone!==before.phone||
    result.repaired!==true||result.readyForLiveCalls!==false||typeof result.readyForActivation!=='boolean'||!after)return false;
 const state=result.readyForActivation?'ready':'attention';
 if(result.readyForActivation?result.lifecycleState!=='ACTIVE':!['ACTION_REQUIRED','SUSPENDED'].includes(result.lifecycleState))return false;
 return exactContinuedOrder(before,{state,channelId:result.channelId},after,tenant);
}

// Guidance is derived only from the saved order and the same exact facts as
// the action controls. It never submits payment, repairs or activates a line.
export function setupNextAction(state:{order:Row|null;readiness:ReturnType<typeof voiceReadiness>;parentUnavailable?:boolean;canAdmin:boolean;canActivate:boolean;live:boolean;callVerified:boolean;checkoutAvailable:boolean;canRepair:boolean;exactChannel:boolean;billingReady:boolean}):{kind:string;title:string;description:string}{
 const {order,readiness,parentUnavailable,canAdmin,canActivate,live,callVerified,checkoutAvailable,canRepair,exactChannel,billingReady}=state;
 const hint=(kind:string,title:string,description:string)=>({kind,title,description});
 if(readiness==='unverified')return hint('refresh','Refresh the current connection','Use Check progress or Retry workspace connection before trusting phone readiness. Your original setup remains saved.');
 if(!canAdmin)return hint('admin','Ask your organization administrator','You can review the saved setup, but an administrator needs to make changes.');
 if(setupNeedsProviderReview(order))return hint('ownership','Confirm existing number ownership','Check provider ownership for the saved number. Do not choose or purchase another number while ownership is uncertain.');
 if(setupSelectionDeadlineBlocked(order))return hint('expired','Saved number selection expired','The original selection deadline passed before setup could continue. Check progress before deliberately reviewing a new selection. No replacement was purchased by this check.');
 if(readiness==='unconfigured')return hint('voice','Voice service needs support attention','Contact OperatorOS support to finish the voice connection. Your business and number selection remain saved.');
 if(parentUnavailable&&order&&!order.channelId)return hint('parent','Twilio parent connection needs support attention','Your original number selection is saved. Contact OperatorOS support, then use Check progress. Number search and the voice model may be available even before the parent connection is configured.');
 if(!order)return hint('review','Review your saved setup','Use Check progress before making a new number selection.');
 if(!order.channelId){
  if(order.status==='awaiting_payment')return checkoutAvailable?hint('payment','Complete the reviewed number payment','Use the secure payment link for this exact number, then return and check progress.'):hint('settlement','Review the saved number payment','Check progress for settlement. Continue only the saved setup if further review is needed.');
  if(['selected','provisioning'].includes(order.status))return hint('continue','Continue the saved number setup','Your number selection is saved. Continue the original setup, not a replacement purchase.');
  return hint('review','Review the saved number order','Check progress and review connection issues before choosing another number.');
 }
 if(!exactChannel)return hint('review','Review the saved connection','The saved number does not match current connection records. Check progress before attempting activation.');
 if(!billingReady)return hint('billing','Confirm the number subscription','Billing for this exact line has not been verified. Check progress; do not buy a replacement number.');
 if(live&&canActivate)return callVerified?hint('review-calls','Review recent calls and follow-ups','A completed call is saved. Make a new test call if the connection changed, then review the current result.'):hint('test-call','Make a short test call','Use Call your receptionist, leave a simple request, and then review the call and follow-up.');
 if(canActivate)return hint('activate','Enable your verified receptionist','Your exact number and its connection are ready for the activation request. Use Turn on my receptionist, then check progress.');
 if(canRepair)return hint('repair','Check the saved phone connection','Use Check and repair connection for this number. This does not purchase a new line or turn on AI answering.');
 return hint('review','Review the receptionist and workflow','The saved connection is not ready for activation. Check progress or review connection issues.');
}
