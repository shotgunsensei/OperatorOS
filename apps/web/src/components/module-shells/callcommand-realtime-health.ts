import {isLiveProviderCall} from './callcommand-live-history';

type Row=Record<string,unknown>;
const object=(v:unknown):Row=>v&&typeof v==='object'&&!Array.isArray(v)?v as Row:{};
const date=(v:unknown)=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+\-]\d{2}:\d{2})$/.test(v)&&Number.isFinite(Date.parse(v))?new Date(v).toISOString():null;
const safeErrors:Record<string,string>={
 CALLCOMMAND_REALTIME_ACCEPT_DECLINED:'The AI provider declined the incoming call.',
 CALLCOMMAND_REALTIME_ACCEPT_FAILED:'The AI provider could not accept the incoming call.',
 CALLCOMMAND_REALTIME_ACCEPT_OUTCOME_UNKNOWN:'The AI provider acceptance could not be confirmed.',
 CALLCOMMAND_SIP_FAILED:'The carrier-to-AI connection failed.',
 CALLCOMMAND_REALTIME_SETUP_FAILED:'The AI conversation setup failed.',
 CALLCOMMAND_REALTIME_PROVIDER_ERROR:'The AI provider reported an error.',
 CALLCOMMAND_REALTIME_SOCKET_CLOSED:'The AI conversation connection closed unexpectedly.',
 CALLCOMMAND_REALTIME_TIMEOUT:'The AI conversation connection timed out.',
 CALLCOMMAND_REALTIME_RECOVERY_EXHAUSTED:'The AI connection could not be recovered.',
 CALLCOMMAND_REALTIME_RECOVERY_OPEN_FAILED:'The AI connection could not be reopened.',
 CALLCOMMAND_REALTIME_NOT_CONFIGURED:'Required AI configuration was unavailable.',
 CALLCOMMAND_REALTIME_CAPACITY_UNAVAILABLE:'No authorized live call lane was available.',
 CALLCOMMAND_REALTIME_CONFIGURATION_INACTIVE:'The assigned AI call configuration was inactive.',
 CALLCOMMAND_REALTIME_ROUTE_UNAUTHORIZED:'The incoming AI route could not be authorized.',
 CALLCOMMAND_REALTIME_FAILED:'The AI conversation was not confirmed.',
};
function safeError(v:unknown){return typeof v==='string'&&Object.hasOwn(safeErrors,v)?{code:v,detail:safeErrors[v]}:v?{code:null,detail:'A provider error was recorded. Review the call timeline for the saved outcome.'}:null;}
const carrierOutcomes:Record<string,string>={completed:'Carrier leg ended',failed:'Carrier leg failed',busy:'Busy','no-answer':'No answer',canceled:'Canceled',cancelled:'Canceled'};
export type RealtimeHealthView={state:'unavailable'|'unconfigured'|'disabled'|'not_verified'|'failed'|'previously_connected';label:string;detail:string;lastConnectedAt:string|null;lastCompletedAt:string|null;lastFailureAt:string|null;error:ReturnType<typeof safeError>;carrierOutcome:string|null};
/** A stored AI sideband witness is historical evidence, never a current connection test. */
export function callCommandRealtimeHealth({verified,configured,realtime,runtime,calls}:{verified:boolean;configured:boolean;realtime:unknown;runtime:unknown;calls:Row[]}):RealtimeHealthView{
 const empty={lastConnectedAt:null,lastCompletedAt:null,lastFailureAt:null,error:null,carrierOutcome:null};
 if(!verified)return {state:'unavailable',label:'AI connection evidence unavailable',detail:'Refresh the current workspace before relying on saved health or call evidence.',...empty};
 const rt=object(realtime),settings=object(runtime),enabled=typeof rt.enabled==='boolean'?rt.enabled:settings.realtimeEnabled;
 const lastConnectedAt=date(rt.lastConnectedAt),live=calls.filter(isLiveProviderCall);
 const completed=live.flatMap(row=>{const connected=date(row.realtimeConnectedAt),ended=date(row.completedAt)??date(row.endedAt);return connected&&ended&&ended>=connected&&row.status==='completed'&&row.realtimeStatus==='completed'?[ended]:[];}).sort().at(-1)??null;
 const failures=live.filter(row=>row.realtimeStatus==='failed').map(row=>({row,when:date(row.realtimeLastEventAt)??date(row.endedAt)??date(row.updatedAt)??date(row.createdAt)}));
 const latestFailure=failures.filter(x=>x.when).sort((a,b)=>String(b.when).localeCompare(String(a.when)))[0];
 const undatedFailure=failures.find(x=>!x.when);
 const newerFailure=undatedFailure??(latestFailure&&(!lastConnectedAt||String(latestFailure.when)>=lastConnectedAt)?latestFailure:null);
 const failure=!!newerFailure||rt.healthStatus==='degraded'||!!rt.lastErrorCode;
 const error=safeError(newerFailure?.row.realtimeErrorCode??rt.lastErrorCode)??(failure?{code:null,detail:'Saved evidence does not confirm an AI conversation. Review the call timeline.'}:null);
 const carrier=String(newerFailure?.row.providerOutcome??'');
 const evidence={lastConnectedAt,lastCompletedAt:completed,lastFailureAt:newerFailure?.when??latestFailure?.when??null,error,carrierOutcome:Object.hasOwn(carrierOutcomes,carrier)?carrierOutcomes[carrier]:null};
 if(!configured||rt.configured===false)return {state:'unconfigured',label:'AI configuration not ready',detail:'Configure the required OpenAI project, webhook, SIP route and approved model before enabling live calls.',...evidence};
 if(enabled===false)return {state:'disabled',label:'AI calling not enabled',detail:'Configuration alone does not connect a call. Complete setup and explicitly enable live AI calling.',...evidence};
 if(failure)return {state:'failed',label:'AI connection needs attention',detail:'A newer AI call failure or degraded runtime was recorded. Saved number checks do not confirm an AI conversation.',...evidence};
 if(enabled===true&&rt.healthStatus==='healthy'&&lastConnectedAt)return {state:'previously_connected',label:'Previous live AI connection confirmed',detail:'A stored organization AI connection witness exists. This is historical evidence, not a live probe or proof that every number works.',...evidence};
 return {state:'not_verified',label:'AI connection not yet verified',detail:'Configuration is saved, but no current successful AI connection is confirmed. After enabling the line, make a short real call and review its outcome.',...evidence};
}
