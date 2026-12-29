export function isLiveProviderCall(call:Record<string,unknown>|null|undefined){
 return call?.provider==='twilio'&&(call.direction==='inbound'||call.direction==='outbound')&&typeof call.providerCallSid==='string'&&Boolean(call.providerCallSid.trim());
}


type CallHistoryRow=Record<string,unknown>;
const CARRIER_TERMINAL_OUTCOMES:Record<string,string>={completed:'Completed',failed:'Failed',busy:'Busy',
 no_answer:'No answer',canceled:'Canceled',refused:'Refused',voicemail:'Voicemail',transferred:'Transferred'};
const SAVED_CALL_STATES:Record<string,string>={ringing:'Ringing',in_progress:'In progress',answered:'Answered',connected:'Connected',
 completed:'Completed',failed:'Failed',canceled:'Canceled',blocked:'Blocked',pending:'Pending',queued:'Queued'};
const FAILURE_REFERENCES=new Set([
 'CALLCOMMAND_REALTIME_ACCEPT_DECLINED','CALLCOMMAND_REALTIME_ACCEPT_FAILED','CALLCOMMAND_REALTIME_ACCEPT_OUTCOME_UNKNOWN',
 'CALLCOMMAND_REALTIME_CONFIGURATION_INACTIVE','CALLCOMMAND_REALTIME_POLICY_UNSATISFIED','CALLCOMMAND_REALTIME_CAPACITY_UNAVAILABLE',
 'CALLCOMMAND_REALTIME_CUSTODIAN_MISSING','CALLCOMMAND_REALTIME_NOT_CONFIGURED','CALLCOMMAND_REALTIME_RECORDING_UNAVAILABLE',
 'CALLCOMMAND_REALTIME_SETUP_FAILED','CALLCOMMAND_REALTIME_OWNER_EXPIRED','CALLCOMMAND_REALTIME_TIMEOUT',
 'CALLCOMMAND_REALTIME_PROVIDER_ERROR','CALLCOMMAND_REALTIME_SOCKET_CLOSED','CALLCOMMAND_REALTIME_RECOVERY_EXHAUSTED',
 'CALLCOMMAND_REALTIME_RECOVERY_OPEN_FAILED','CALLCOMMAND_REALTIME_PROCESS_STOPPED','CALLCOMMAND_REALTIME_CALLBACK_FAILED',
 'CALLCOMMAND_REALTIME_CALL_CONFLICT','CALLCOMMAND_REALTIME_WEBHOOK_CONFLICT','CALLCOMMAND_COMMERCIAL_LINE_NOT_READY',
 'CALLCOMMAND_SIP_FAILED','CALLCOMMAND_SIP_BUSY','CALLCOMMAND_SIP_NO_ANSWER','CALLCOMMAND_SIP_CANCELED','CALLCOMMAND_SIP_AI_UNCONFIRMED',
]);

export function safeRealtimeFailureReference(value:unknown):string|null {
 return typeof value==='string'&&FAILURE_REFERENCES.has(value)?value:null;
}
function recordedTimestamp(value:unknown):boolean {
 return typeof value==='string'&&Number.isFinite(Date.parse(value));
}
export function hasRecordedCarrierTerminal(call:CallHistoryRow):boolean {
 return recordedTimestamp(call.terminalReconciledAt)&&typeof call.providerOutcome==='string'&&Object.hasOwn(CARRIER_TERMINAL_OUTCOMES,call.providerOutcome);
}
export function carrierHistoryOutcome(call:CallHistoryRow):string {
 if(hasRecordedCarrierTerminal(call))return `Carrier outcome: ${CARRIER_TERMINAL_OUTCOMES[String(call.providerOutcome)]}`;
 if(call.realtimeStatus==='failed'||recordedTimestamp(call.terminalReconciledAt))return 'Carrier end not confirmed';
 const state=typeof call.status==='string'&&Object.hasOwn(SAVED_CALL_STATES,call.status)?SAVED_CALL_STATES[call.status]:null;
 return state?`Last saved call state: ${state}`:'Saved call state unavailable';
}
export function aiHistoryOutcome(call:CallHistoryRow):string {
 const connected=recordedTimestamp(call.realtimeConnectedAt);
 if(call.realtimeStatus==='failed')return connected?'AI failed after connection':'AI connection failed';
 if(call.realtimeStatus==='completed')return connected?'AI conversation completed':'AI marked complete; connection unconfirmed';
 if(connected)return 'AI connection confirmed';
 if(call.realtimeStatus==='pending'||call.realtimeStatus==='connecting'||call.realtimeStatus==='connected')return 'AI connection not confirmed';
 if(call.realtimeStatus==='disabled')return 'Realtime AI not tracked';
 return 'AI connection state unavailable';
}
export function aiHistoryConnected(call:CallHistoryRow):boolean {
 return recordedTimestamp(call.realtimeConnectedAt);
}


export function safeHistoryLineMask(value:unknown):string|null {
 return typeof value==='string'&&/^[+0-9]{0,3}[*•]{3,6}[0-9]{4}$/.test(value)?value:null;
}

export function transferHistoryOutcome(call:CallHistoryRow):string|null {
 const labels:Record<string,string>={completed:'Carrier transfer completed; human answer not confirmed',busy:'Human destination busy','no-answer':'Human destination did not answer',failed:'Human transfer failed',canceled:'Human transfer canceled',outside_schedule:'Human transfer refused outside destination hours'};
 return typeof call.transferOutcome==='string'&&Object.hasOwn(labels,call.transferOutcome)?labels[call.transferOutcome]:null;
}
