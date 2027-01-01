'use client';

import {TicketRoutingSettings,TicketRouteChoice,CallTicketReviewWorkday,ExternalTicketDeliveryWorkday,NativeTicketResolutionWorkday,type TicketDestination} from './CallCommandTicketRouting';
import {UnusedRouteCleanup,RoutingAssignments,ConfigurationLabel,ArchiveRouteButton,PublishBasicDraft,ArchivedWorkflowDraftCopy,IncomingLineEvidence,assignedLines,lineLabel,assignableLine,lineRoutingSummary} from './CallCommandRoutingControls';
import {CallCommandSecurityConfirmation} from './CallCommandSecurityConfirmation';
import {isLiveProviderCall,aiHistoryOutcome,carrierHistoryOutcome,hasRecordedCarrierTerminal,aiHistoryConnected,safeRealtimeFailureReference,safeHistoryLineMask,transferHistoryOutcome} from './callcommand-live-history';
import {callCommandRealtimeHealth} from './callcommand-realtime-health';
import CallCommandRealtimeHealth from './CallCommandRealtimeHealth';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Activity, AlertTriangle, ArrowRight, Bot, CheckCircle2, CircleDollarSign, Clock3,
  CreditCard, FileText, GitBranch, HeartPulse, Loader2, PhoneCall, Plus,
  Radio, RefreshCw, Search, ShieldCheck, Users, Workflow,
} from 'lucide-react';
import { getActiveTenantId, moduleShellApi } from '@/lib/auth';
import {transferVerificationResult,transferVerificationError,validTransferCode,transferVerificationView} from './callcommand-transfer-verification';
import {commercialNumberOffers,commercialOfferCurrent,numberSearchMessage,commercialProvisionState} from './callcommand-exact-setup';
import { cardStyle, fontSize, radius, semantic, space } from '@/lib/design-tokens';
import type { CallCommandRouteArea } from './CallCommandRoute.contract';
import CoreSuiteWorkdayBrief from './CoreSuiteWorkdayBrief';
import CallCommandSetup from './CallCommandSetup';
import CallCommandFailureFollowup,{CallCommandInvestigationWorkday,CallCommandCallerRequests,CallCommandCallerWorkday,CallCommandManualNativeIntake} from './CallCommandFailureFollowup';
import CallCommandHistorySearch from './CallCommandHistorySearch';
import CallCommandExistingLine from './CallCommandExistingLine';
import TransferTargetAvailability from './CallCommandTransferTargetAvailability';
import OutcomeWorkflowAction from './OutcomeWorkflowAction';
import { buildCallCommandWorkflowFocus } from '@/lib/companion-workflow';

type Row = Record<string, any>;
type ProductWorkspace = {
  channels: Row[]; profiles: Row[]; targets: Row[]; flows: Row[]; rules: Row[];
  calls: Row[]; tickets: Row[]; leads: Row[]; tasks: Row[]; sessions: Row[];
  actionRuns: Row[]; analytics: Row; usage: Row[]; providers: Row;
};

const panel: React.CSSProperties = {
  ...cardStyle,
  background: 'linear-gradient(145deg,rgba(7,18,27,.99),rgba(9,31,33,.97))',
  borderColor: 'rgba(45,212,191,.2)',
  boxShadow: '0 18px 55px rgba(0,0,0,.23)',
};
const field: React.CSSProperties = {
  width: '100%', boxSizing: 'border-box', color: semantic.text, background: '#061117',
  border: '1px solid rgba(94,234,212,.27)', borderRadius: radius.sm, padding: '10px 11px', colorScheme: 'dark',
};
const primary: React.CSSProperties = {
  border: 0, borderRadius: radius.sm, padding: '10px 14px', background: 'linear-gradient(135deg,#115e59,#047857)',
  color: '#fff', fontWeight: 850, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 7,
};
const quiet: React.CSSProperties = { ...primary, background: '#102630', border: '1px solid rgba(94,234,212,.22)' };

const TEMPLATES = {
  receptionist: { label: 'AI receptionist', description: 'Create an internal caller follow-up task after the recorded call is analyzed.', action: 'task', actionTitle: 'Review caller follow-up' },
  support: { label: 'Support desk', description: 'Create an internal support ticket after recorded call analysis. Choose the external or native app separately.', action: 'ticket', actionTitle: 'Respond to support caller' },
  after_hours: { label: 'After hours', description: 'Create an internal after-hours review task. Set actual opening hours on the number separately.', action: 'task', actionTitle: 'Review after-hours request' },
  lead_capture: { label: 'Lead capture', description: 'Create an internal sales lead after recorded call analysis.', action: 'lead', actionTitle: 'Review new phone lead' },
} as const;

function errorMessage(error: unknown, fallback: string) {
  return (error as any)?.error || (error as any)?.message || fallback;
}

function rows(value: unknown): Row[] { return Array.isArray(value) ? value.filter(item => item && typeof item === 'object') as Row[] : []; }
function nested(value: Row | null, path: string): unknown { return path.split('.').reduce<unknown>((current, key) => current && typeof current === 'object' ? (current as Row)[key] : undefined, value); }
function firstValue(value: Row | null, paths: string[]): unknown { for (const path of paths) { const result = nested(value, path); if (result !== undefined && result !== null) return result; } return undefined; }
function firstBoolean(value: Row | null, paths: string[]): boolean { return firstValue(value, paths) === true; }
function firstNumber(value: Row | null, paths: string[]): number | null { const result = Number(firstValue(value, paths)); return Number.isFinite(result) ? result : null; }
function firstText(value: Row | null, paths: string[]): string { const result = firstValue(value, paths); return typeof result === 'string' ? result : ''; }
function isGeneralProduct(item: Row): boolean { return String(item.productMode ?? 'general') === 'general'; }
function businessHoursText(item: Row, fallback: string): string {
  const configured = item.businessHoursConfig;
  return configured && typeof configured === 'object' && typeof configured.description === 'string'
    ? configured.description
    : fallback;
}
function languageText(item: Row, fallback: string): string {
  const languages = Array.isArray(item.additionalLanguages)
    ? item.additionalLanguages.map((value: unknown) => String(value)).filter(Boolean)
    : [];
  return languages.length ? languages.join(', ') : typeof item.primaryLanguage === 'string' ? item.primaryLanguage : fallback;
}
function providerPriceText(item: Row): string {
  const amount = firstValue(item, ['cost.monthlyAmount', 'monthlyPrice', 'recurringCost']);
  const currency = firstText(item, ['cost.currency']) || 'USD';
  const numeric = typeof amount === 'number' ? amount : typeof amount === 'string' && amount.trim() ? Number(amount) : Number.NaN;
  if (Number.isFinite(numeric)) {
    return `${new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(numeric)} per month, plus provider usage charges`;
  }
  return firstBoolean(item, ['cost.quoteRequired'])
    ? 'Provider quote required; recurring number and usage charges apply'
    : 'Provider recurring price was not returned; usage charges may also apply';
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return <label style={{ display: 'grid', gap: 5, color: semantic.textMuted, fontSize: fontSize.sm }}><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}

function Badge({ children, tone = 'neutral' }: { children: React.ReactNode; tone?: 'good' | 'warn' | 'bad' | 'neutral' }) {
  const color = tone === 'good' ? '#34d399' : tone === 'warn' ? '#fbbf24' : tone === 'bad' ? '#fb7185' : '#94a3b8';
  return <span style={{ border: `1px solid ${color}55`, background: `${color}10`, color, padding: '3px 8px', borderRadius: 999, fontSize: 11, fontWeight: 850, whiteSpace: 'nowrap' }}>{children}</span>;
}

function Heading({ icon, title, subtitle, action }: { icon: React.ReactNode; title: string; subtitle: string; action?: React.ReactNode }) {
  return <div style={{ display: 'flex', flexWrap: 'wrap', gap: 11, alignItems: 'flex-start', marginBottom: 15 }}><span style={{ color: '#2dd4bf', marginTop: 2 }}>{icon}</span><div style={{ flex: '1 1 210px' }}><h2 style={{ margin: 0, fontSize: 19 }}>{title}</h2><p style={{ color: semantic.textMuted, margin: '4px 0 0', fontSize: 13, lineHeight: 1.5 }}>{subtitle}</p></div>{action && <div style={{ marginLeft: 'auto' }}>{action}</div>}</div>;
}

function disabledStyle(enabled: boolean): React.CSSProperties { return enabled ? {} : { opacity: .5, cursor: 'not-allowed' }; }

const newReceptionistDraft=()=>({ name: 'Business receptionist', businessName: '', department: 'Front desk', voice: 'alloy', greeting: 'Thank you for calling. How can I help you today?', tone: 'professional and friendly', purpose: 'Answer common questions, collect the reason for the call, and route callers to the right person.', businessDescription: '', languages: 'English', businessHours: 'Monday through Friday, 9:00 AM to 5:00 PM', fallbackBehavior: 'callback' });
const fallbackGuidance:Record<string,string>={callback:'Offer an internal follow-up when the caller requests it. Do not promise a callback.',transfer:'Offer only verified configured human destinations. If unavailable, explain the limitation.',voicemail:'Offer voicemail only when recording permission and consent requirements allow it.',end_call:'Politely end the call without inventing a resolution.'};
export default function CallCommandCommercialWorkspace({ view, recordId, hrefFor, allowWrite, actorId }: { view: CallCommandRouteArea; actorId?: string; recordId?: string; hrefFor: (path: string) => string; allowWrite: boolean }) {
  const router = useRouter();
  const [product, setProduct] = useState<ProductWorkspace | null>(null);
  const [commercial, setCommercial] = useState<Row | null>(null);
  const [commercialUnavailable, setCommercialUnavailable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [numberPath, setNumberPath] = useState<'new' | 'forward' | 'provider'>('new');
  const [numberSearch, setNumberSearch] = useState({
    country: 'US', numberType: 'local' as 'local' | 'toll_free', areaCode: '',
    locality: '', region: '', postalCode: '', contains: '',
  });
  const [availableNumbers, setAvailableNumbers] = useState<Row[]>([]);
  const [existingNumber, setExistingNumber] = useState({ phone: '', connectionType: 'forwarding', friendlyName: 'Main business line' });
  const [provisionProfileId, setProvisionProfileId] = useState('');
  const [provisionFlowId, setProvisionFlowId] = useState('');
  const [connectionPlan, setConnectionPlan] = useState<Row | null>(null);
  const [numberChargeConfirmed, setNumberChargeConfirmed] = useState(false);
  const numberActionLock = useRef(false);
  const [releaseNumberId, setReleaseNumberId] = useState('');
  const [releasePhrase, setReleasePhrase] = useState('');
  const [agent, setAgent] = useState(newReceptionistDraft);
  const [agentBaseline, setAgentBaseline] = useState<Row | null>(null);
  const [editingAgentId, setEditingAgentId] = useState('');
  const [editingAgentVersion,setEditingAgentVersion]=useState<number|null>(null);
  const resetAgent=()=>{setEditingAgentId('');setEditingAgentVersion(null);setAgentBaseline(null);setAgent(newReceptionistDraft());};
  const [templateKey, setTemplateKey] = useState<keyof typeof TEMPLATES>('receptionist');
  const [flow, setFlow] = useState<{ name: string; description: string; channelId: string }>({ name: 'AI receptionist workflow', description: TEMPLATES.receptionist.description, channelId: '' });
  const [alertBinding,setAlertBinding]=useState<{lineId:string;channelVersion:number;ruleVersion:number}|null>(null);
  const [alertConfirmed,setAlertConfirmed]=useState(false);
  const [alerts, setAlerts] = useState({ emailEnabled: false, email: '', slackEnabled: false, slackEndpointId: '', webhookEnabled: false, webhookEndpointId: '' });
  const [transfer, setTransfer] = useState({ label: 'On-call team member', phone: '' });
  const [verificationCode, setVerificationCode] = useState<Record<string, string>>({});
  const verificationBusy=useRef(false);
  const [selectedCallId, setSelectedCallId] = useState(recordId ?? '');
  const historyReview=useRef<{id:string;tenant:string}|null>(null);
  const [callDetail, setCallDetail] = useState<Row | null>(null);
  const [callDetailLoading, setCallDetailLoading] = useState(false);
  const [callQuery, setCallQuery] = useState('');
  const canWrite = allowWrite && commercial?.capabilities?.canWrite === true;
  // Local edit access can narrow current server capabilities, never widen it.
  const canAdmin = canWrite && commercial?.capabilities?.canAdmin === true;

  const refresh = useCallback(async () => {
    const [productResult, commercialResult] = await Promise.allSettled([
      moduleShellApi.callcommand.productWorkspace(), moduleShellApi.callcommand.commercialWorkspace(),
    ]);
    const value = productResult.status === 'fulfilled' ? productResult.value as ProductWorkspace : null;
    const productCollections = ['channels','profiles','targets','flows','rules','calls','tickets','leads','tasks','sessions','actionRuns'] as const;
    if (!value || !productCollections.every(key => Array.isArray(value[key])
      && value[key].every(item => item !== null && typeof item === 'object' && !Array.isArray(item)))) {
      // Rejected and malformed product reads invalidate commercial authority.
      // Keep the last verified review data, not its former permissions.
      setCommercial(null); setCommercialUnavailable(true);
      throw new Error('CallCommand could not refresh its current workspace. Retry the workspace connection.');
    }
    setProduct(value);
    const generalChannels = value.channels.filter(isGeneralProduct);
    const generalChannelIds = new Set(generalChannels.map(item => String(item.id)));
    const generalCalls = value.calls.filter(item => isLiveProviderCall(item)&&(item.generalHistoryVerified===true||generalChannelIds.has(String(item.channelId ?? ''))));
    const alertLines=generalChannels.filter(assignableLine);
    const requestedLine=typeof window==='undefined'?'':new URLSearchParams(window.location.search).get('line')??'';
    setFlow(current => ({
      ...current,
      channelId: alertLines.some(line=>String(line.id)===current.channelId)?current.channelId:
        alertLines.some(line=>String(line.id)===requestedLine)?requestedLine:alertLines.length===1?String(alertLines[0].id):'',
    }));
    // The recent snapshot is capped. Refreshing must never silently switch a
    // selected history record to an unrelated recent call. Exact detail still
    // revalidates the selected record against current tenant access.
    setSelectedCallId(current => current || recordId || String(generalCalls[0]?.id ?? ''));
    const fresh = commercialResult.status === 'fulfilled' ? commercialResult.value as Row : null;
    if (!fresh || typeof fresh.capabilities?.canWrite !== 'boolean' || typeof fresh.capabilities?.canAdmin !== 'boolean') {
      setCommercial(null); setCommercialUnavailable(true);
      throw new Error('CallCommand could not refresh current access, pricing and phone readiness. Retry the workspace connection.');
    }
    setCommercial(fresh); setCommercialUnavailable(false);
  }, [recordId]);

  useEffect(() => { let active = true; setLoading(true); refresh().catch(caught => active && setError(errorMessage(caught, 'CallCommand could not be loaded.'))).finally(() => active && setLoading(false)); return () => { active = false; }; }, [refresh]);

  useEffect(() => {
    if (!selectedCallId || !product) { setCallDetail(null); setCallDetailLoading(false); return; }
    const generalChannelIds = new Set(product.channels.filter(isGeneralProduct).map(item => String(item.id)));
    const selected = product.calls.find(item => String(item.id) === selectedCallId && isLiveProviderCall(item)&&(item.generalHistoryVerified===true||generalChannelIds.has(String(item.channelId ?? ''))));
    const tenant=getActiveTenantId();
    if (!selected && selectedCallId!==recordId && !(historyReview.current?.id===selectedCallId&&historyReview.current.tenant===tenant)) { setCallDetail(null); setCallDetailLoading(false); return; }
    let active = true;
    setCallDetail(null);
    setCallDetailLoading(true);
    moduleShellApi.callcommand.productCall(selectedCallId)
      .then(value => { if(active&&getActiveTenantId()===tenant){const result=value as Row;if(result.call?.id===selectedCallId&&isLiveProviderCall(result.call)&&(result.call.generalHistoryVerified===true||generalChannelIds.has(String(result.call?.channelId??''))))setCallDetail(result);else setCallDetail(null);}})
      .catch(caught => { if (active) { setCallDetail(null); setError(errorMessage(caught, 'This call record could not be loaded.')); } })
      .finally(() => { if (active) setCallDetailLoading(false); });
    return () => { active = false; };
  }, [product, selectedCallId,recordId]);

  async function run(key: string, operation: () => Promise<any>, success: string) {
    if (busy || !canWrite) return null;
    setBusy(key); setError(''); setNotice('');
    try {
      const result = await operation();
      setNotice(success);
      try { await refresh(); }
      catch (refreshError) { setError(`The change was saved, but the refreshed workspace could not be loaded: ${errorMessage(refreshError, 'refresh failed')}`); }
      return result;
    }
    catch (caught) { setError(errorMessage(caught, 'The operation could not be completed.')); return null; }
    finally { setBusy(''); }
  }

  async function verifyTransfer(item:Row,action:'start'|'check') {
    const targetId=String(item.id??''),tenant=getActiveTenantId(),code=verificationCode[targetId]??'';
    if(!tenant||!targetId||!canWrite||busy||verificationBusy.current||
      !product?.targets.some(row=>row.id===item.id)||action==='check'&&!validTransferCode(code))return;
    const current=product.targets.find(row=>row.id===item.id);
    if(!current)return;
    const state=transferVerificationView(current);
    if(action==='start'?!state.send:!state.check)return;
    verificationBusy.current=true;setBusy('verify-'+action+':'+targetId);setError('');setNotice('');
    if(action==='start')setVerificationCode(old=>({...old,[targetId]:''}));
    try {
      const result=action==='start'?await moduleShellApi.callcommand.productStartTargetVerification(targetId):
        await moduleShellApi.callcommand.productCheckTargetVerification(targetId,{code});
      if(getActiveTenantId()!==tenant)return;
      const notice=transferVerificationResult(result,action);
      setNotice(notice);
      if(action==='check')setVerificationCode(old=>({...old,[targetId]:''}));
      try {await refresh();}catch{setError('The verification response was received, but the saved destination could not be refreshed. Refresh before using it.');}
    }catch(caught){
      if(getActiveTenantId()!==tenant)return;
      const failure=transferVerificationError(caught);
      if(failure.clearCode)setVerificationCode(old=>({...old,[targetId]:''}));
      setError(failure.message);
      // A failed attempt can expire or invalidate the saved challenge. Read the
      // workspace again without sending another code or retrying verification.
      try {await refresh();}catch{setError(failure.message+' Refresh the workspace before trying again.');}
    }finally{verificationBusy.current=false;setBusy('');}
  }

  const generalChannels = (product?.channels ?? []).filter(isGeneralProduct);
  const allGeneralProfiles = (product?.profiles ?? []).filter(isGeneralProduct);
  const generalProfiles=allGeneralProfiles.filter(x=>x.status!=='archived');
  const allGeneralFlows = (product?.flows ?? []).filter(isGeneralProduct);
  const generalFlows=allGeneralFlows.filter(x=>x.status!=='archived');
  const generalChannelIds = new Set(generalChannels.map(item => String(item.id)));
  const generalCalls = (product?.calls ?? []).filter(item => isLiveProviderCall(item)&&(item.generalHistoryVerified===true||generalChannelIds.has(String(item.channelId ?? ''))));
  const generalCallIds = new Set(generalCalls.map(item => String(item.id)));
  const commercialProduct = product ? {
    ...product,
    channels: generalChannels,
    profiles: generalProfiles,
    flows: generalFlows,
    calls: generalCalls,
    sessions: product.sessions.filter(item => generalChannelIds.has(String(item.channelId ?? ''))),
    actionRuns: product.actionRuns.filter(item => generalCallIds.has(String(item.callId ?? ''))),
    tickets: product.tickets.filter(item => !item.callId || generalCallIds.has(String(item.callId))),
    leads: product.leads.filter(item => !item.callId || generalCallIds.has(String(item.callId))),
    tasks: product.tasks.filter(item => !item.callId || generalCallIds.has(String(item.callId))),
  } : null;
  const [activationLineId,setActivationLineId]=useState(''),[activationConfirmed,setActivationConfirmed]=useState(false);
  const activeChannel = generalChannels.find(item => item.id === activationLineId&&assignableLine(item))??generalChannels.find(item=>item.id===flow.channelId&&assignableLine(item))??generalChannels.find(assignableLine)??null;
  const assignedProfile = activeChannel?.profileId
    ? generalProfiles.find(item => item.id === activeChannel.profileId && item.status === 'active') ?? null
    : null;
  const availableProfile = assignedProfile ?? generalProfiles.find(item => item.status === 'active') ?? null;
  const activeFlow = activeChannel ? generalFlows.find(item => item.id === activeChannel.activeFlowId && item.status === 'active'&&Number.isSafeInteger(item.activeVersion)&&item.activeVersion>0) ?? null : null;
  const endpoints = rows(product?.providers?.webhookEndpoints);
  const telephonyProvider = product?.providers?.telephony as Row | undefined;
  // Runtime credential presence is configuration, not a provider response.
  const telephonyConfigured = !commercialUnavailable && telephonyProvider?.configured === true;
  const callRows = generalCalls.filter(item => !callQuery || `${item.subjectName ?? ''} ${item.phoneMasked ?? ''} ${item.summary ?? ''} ${carrierHistoryOutcome(item)} ${aiHistoryOutcome(item)} ${safeRealtimeFailureReference(item.realtimeErrorCode) ?? ''}`.toLowerCase().includes(callQuery.toLowerCase()));
  const commercialNumbers = rows(firstValue(commercial, ['numbers', 'phoneNumbers', 'telephony.numbers']));
  const displayedNumbers = commercialNumbers.length ? commercialNumbers : generalChannels;
  const reconciliationIssues = rows(firstValue(commercial, ['numberReconciliationIssues']));
  const selectedCommercialNumber = activeChannel
    ? commercialNumbers.find(item => String(item.id) === String(activeChannel.id)) ?? null
    : null;
  const providerReady = selectedCommercialNumber?.providerReady === true;
  const numberVerified = Boolean(selectedCommercialNumber?.providerNumberStatus === 'active' && selectedCommercialNumber?.providerVerifiedAt);
  const routingVerified = Boolean(selectedCommercialNumber?.healthStatus === 'healthy' && selectedCommercialNumber?.healthCheckedAt);
  const voiceChecksPassed = telephonyConfigured && providerReady && numberVerified && routingVerified;
  const numberBillingReady = !!selectedCommercialNumber && (['included','active'].includes(String(selectedCommercialNumber.billingStatus ?? ''))
    || (selectedCommercialNumber.billingStatus === 'grace_period' && !!selectedCommercialNumber.billingGraceExpiresAt
      && new Date(selectedCommercialNumber.billingGraceExpiresAt).getTime() > Date.now()));
  const realtimeConfigured = firstBoolean(commercial, ['readiness.realtimeConfigured', 'realtime.configured']);
  const realtimeModel = firstText(commercial, ['realtime.model', 'readiness.realtimeModel']);
  const runtimeSettings = (firstValue(commercial, ['runtime']) as Row | undefined) ?? {};
  const realtimeEvidence=callCommandRealtimeHealth({verified:!!commercial&&!commercialUnavailable,configured:realtimeConfigured,realtime:firstValue(commercial,['realtime']),runtime:runtimeSettings,calls:generalCalls});
  const goLiveReady = !commercialUnavailable && providerReady && numberVerified && routingVerified && numberBillingReady && realtimeConfigured
    && Boolean(activeChannel && assignedProfile && activeFlow)&&['not-configured','disabled','enabled'].includes(activeChannel?.callerConfirmationState);
  const exactActivationReady=goLiveReady&&!!activationLineId&&activeChannel?.id===activationLineId&&[activeChannel?.version,assignedProfile?.version,activeFlow?.activeVersion].every(v=>Number.isSafeInteger(v)&&v>0);
  useEffect(()=>setActivationConfirmed(false),[activationLineId,activeChannel?.version,assignedProfile?.version,activeFlow?.activeVersion,activeChannel?.callerConfirmationState,commercialUnavailable]);
  const lanePrice = firstNumber(commercial, ['pricing.additionalLaneMonthly', 'pricing.laneMonthly', 'capacity.additionalLanePrice', 'lanePrice']);

  useEffect(() => {
    if (!provisionProfileId && generalProfiles.length === 1) setProvisionProfileId(String(generalProfiles[0].id));
    if (!provisionFlowId && generalFlows.filter(item => item.status === 'active').length === 1) {
      setProvisionFlowId(String(generalFlows.find(item => item.status === 'active')?.id ?? ''));
    }
  }, [generalProfiles, generalFlows, provisionProfileId, provisionFlowId]);

  useEffect(() => {
    const selectedChannel=generalChannels.find(item=>String(item.id)===flow.channelId&&assignableLine(item));
    const selectedChannelId=String(selectedChannel?.id??'');
    const managedRules=(product?.rules??[]).filter(item=>item.managedKey===`commercial_channel_alerts:${selectedChannelId}`);
    const managedRule=managedRules.length===1?managedRules[0]:undefined;
    const version=Number(managedRule?.version??0);
    setAlertConfirmed(false);
    setAlertBinding(selectedChannel&&Number.isSafeInteger(selectedChannel.version)&&selectedChannel.version>0&&managedRules.length<=1&&Number.isSafeInteger(version)&&version>=0?
     {lineId:selectedChannelId,channelVersion:selectedChannel.version,ruleVersion:version}:null);
    const configuredActions = rows(managedRule?.actionsJson);
    const email = configuredActions.find(item => item.actionType === 'email');
    const slack = configuredActions.find(item => item.actionType === 'slack');
    const webhook = configuredActions.find(item => item.actionType === 'webhook');
    setAlerts({
      emailEnabled: Boolean(email && email.enabled !== false),
      email: String(email?.destination ?? ''),
      slackEnabled: Boolean(slack && slack.enabled !== false),
      slackEndpointId: String(slack?.endpointId ?? ''),
      webhookEnabled: Boolean(webhook && webhook.enabled !== false),
      webhookEndpointId: String(webhook?.endpointId ?? ''),
    });
  }, [flow.channelId, product]);
  const alertLine=generalChannels.find(item=>String(item.id)===flow.channelId&&assignableLine(item));
  const alertReady=!!alertBinding&&!!alertLine&&alertBinding.lineId===flow.channelId&&alertBinding.channelVersion===alertLine.version&&!commercialUnavailable;

  const readiness = [
    { label: 'AI receptionist assigned', ready: Boolean(assignedProfile), detail: assignedProfile ? `${assignedProfile.name} is assigned to this number.` : 'Create and assign the receptionist who will answer this number.' },
    { label: 'Phone number connected', ready: numberVerified, detail: numberVerified ? 'Twilio confirms this number is active.' : activeChannel ? 'The number is saved, but Twilio has not confirmed it is active.' : 'Get a new number or connect your existing number.' },
    { label: 'Published workflow assigned', ready: Boolean(activeFlow), detail: activeFlow ? `${activeFlow.name} is published and assigned to this number.` : 'Choose a template, publish it, and assign it to this number.' },
    {label:'Caller confirmation reviewed',ready:['not-configured','disabled','enabled'].includes(activeChannel?.callerConfirmationState),detail:lineRoutingSummary(activeChannel??undefined,activeFlow??undefined).callerStatus},
    { label: 'Incoming call route verified', ready: routingVerified, detail: routingVerified ? 'Saved incoming-route configuration passed its checks; a real call is still needed to verify delivery.' : 'The incoming call route must pass a health check before go-live.' },
    { label: 'Phone number billing active', ready: numberBillingReady, detail: numberBillingReady ? 'This number is included, paid, or within an active payment grace period.' : 'Number billing must be active before this line can accept live calls.' },
    { label: 'Twilio connection ready', ready: providerReady, detail: providerReady ? 'Twilio is ready for this organization.' : 'This organization still needs a Twilio connection.' },
    { label: 'OpenAI Realtime SIP configured', ready: realtimeConfigured, detail: realtimeConfigured ? `${realtimeModel || 'The approved Realtime model'} configuration is saved. This is not a live AI connection test.` : 'A deployment administrator must configure the OpenAI project, webhook signature, SIP route secret, and approved model.' },
  ];

  useEffect(() => {
    const invalidate = (event: StorageEvent) => {
      if (event.key === 'activeTenantId' || event.key === null) {
        setAvailableNumbers([]); setNumberChargeConfirmed(false); setNotice('');
      }
    };
    window.addEventListener('storage', invalidate);
    return () => window.removeEventListener('storage', invalidate);
  }, []);

  function resetNumberOffers() {
    setAvailableNumbers([]);
    setNumberChargeConfirmed(false);
    setNotice('');
    setError('');
  }

  function editNumberSearch(next: typeof numberSearch) {
    if (busy) return;
    setNumberSearch(next);
    resetNumberOffers();
  }

  async function searchNumbers() {
    if (!canAdmin || busy || numberActionLock.current || numberPath !== 'new') return;
    const tenant = getActiveTenantId();
    if (!tenant) { setError('Select your organization before searching for phone numbers.'); return; }
    numberActionLock.current = true;
    resetNumberOffers();
    setBusy('number-search'); setConnectionPlan(null);
    try {
      const result = await moduleShellApi.callcommand.commercialSearchNumbers(numberSearch, tenant) as Row;
      const requestKey = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      if (getActiveTenantId() !== tenant) throw new Error('The organization changed. Search again in the current organization.');
      const found = commercialNumberOffers(result, numberSearch, tenant, requestKey);
      setAvailableNumbers(found);
      setNotice(found.length
        ? `${found.length} voice number${found.length === 1 ? '' : 's'} found. Review and acknowledge the recurring phone-service charge before purchasing.`
        : 'No matching voice numbers were returned. Try a nearby area code or locality.');
    } catch (caught) { setError(numberSearchMessage(caught)); }
    finally { numberActionLock.current = false; setBusy(''); }
  }

  async function provisionNumber(item: Row) {
    if (busy || numberActionLock.current || numberPath !== 'new' || !availableNumbers.includes(item)) return;
    const tenant = getActiveTenantId();
    if (!tenant || !commercialOfferCurrent(item, numberSearch, tenant)) {
      resetNumberOffers(); setError('The organization or number search changed. Search again and review the charge.'); return;
    }
    if (!canAdmin || !numberChargeConfirmed) {
      setError('An organization administrator must acknowledge the recurring phone-service charge before purchasing a number.');
      return;
    }
    const phone = item.phoneE164;
    numberActionLock.current = true;
    setBusy(`provision:${item.id ?? phone}`); setError(''); setNotice('');
    const request = {
      providerNumberId: item.id ?? item.providerId,
      phone,
      numberType: item.numberType ?? numberSearch.numberType,
      country: numberSearch.country,
      areaCode: numberSearch.areaCode || undefined,
      locality: numberSearch.locality || undefined,
      region: numberSearch.region || undefined,
      postalCode: numberSearch.postalCode || undefined,
      contains: numberSearch.contains || undefined,
      profileId: provisionProfileId || (generalProfiles.length === 1 ? generalProfiles[0]?.id : undefined),
      flowId: provisionFlowId || (generalFlows.filter(candidate => candidate.status === 'active').length === 1
        ? generalFlows.find(candidate => candidate.status === 'active')?.id : undefined),
      idempotencyKey: item.uiIdempotencyKey,
      confirmRecurringProviderCharge: true,
    };
    try {
      const result = await moduleShellApi.callcommand.commercialProvisionNumber(request, tenant) as Row;
      if (getActiveTenantId() !== tenant) { resetNumberOffers(); setError('The organization changed. Return to the original organization and check the number status before retrying.'); return; }
      setNumberChargeConfirmed(false);
      const provisionState=commercialProvisionState(result,{tenant,phone,idempotencyKey:request.idempotencyKey});
      if(provisionState!=='acquired'){
        // Do not remove the original offer/key or claim a number is active.
        // A refresh is read-only; staff can retry this exact selection.
        setError(provisionState==='pending'
          ?'This exact number order is still pending. Check your phone lines, then retry only the original selection if needed.'
          :'The exact number acquisition could not be confirmed. Check your phone lines before retrying the original selection.');
        try{await refresh();}catch{/* The original order remains unconfirmed. */}
        return;
      }
      setAvailableNumbers(current => current.filter(candidate => (candidate.phoneE164 ?? candidate.phone ?? candidate.number) !== phone));
      setNotice(result.readyForActivation===true
        ? 'Number acquired and routing verified. Complete the live activation check before taking calls.'
        : `Twilio acquired the number. Setup is in ${String(result.lifecycleState).replaceAll('_', ' ').toLowerCase()} and live calls remain locked.`);
      await refresh();
    } catch (caught) {
      if (getActiveTenantId() !== tenant) { resetNumberOffers(); setError('The organization changed. Return to the original organization and check the number status before retrying.'); return; }
      const failure = caught as Row;
      if (failure?.code === 'CALLCOMMAND_NUMBER_INVENTORY_CHANGED' || failure?.refreshSearch === true) {
        setNotice('That number was just claimed. CallCommand is refreshing the available-number list now.');
        setAvailableNumbers([]);
        setNumberChargeConfirmed(false);
        setBusy('number-search');
        try {
          const refreshed = await moduleShellApi.callcommand.commercialSearchNumbers(numberSearch, tenant) as Row;
          const requestKey = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
          if (getActiveTenantId() !== tenant) throw new Error('The organization changed. Search again in the current organization.');
          setAvailableNumbers(commercialNumberOffers(refreshed, numberSearch, tenant, requestKey));
        } catch (searchFailure) {
          setError(numberSearchMessage(searchFailure));
        }
      } else if (failure?.code === 'CALLCOMMAND_NUMBER_BILLING_REQUIRED' && failure.required) {
        const billingKey = `managed-number-billing:${globalThis.crypto?.randomUUID?.() ?? Date.now()}`;
        try {
          const billing = await moduleShellApi.callcommand.commercialNumberBilling({
            billableLocalQuantity: Number(failure.required.billableLocalQuantity ?? 0),
            billableTollFreeQuantity: Number(failure.required.billableTollFreeQuantity ?? 0),
            idempotencyKey: billingKey,
          }, tenant) as Row;
          if (getActiveTenantId() !== tenant) { resetNumberOffers(); setError('The organization changed. Return to the original organization to review billing.'); return; }
          if (billing.checkoutUrl) {
            setNotice('OperatorOS opened secure billing for the required number quantity. Return here after Stripe confirms payment, then choose the number again.');
            window.location.assign(String(billing.checkoutUrl));
          } else {
            setNotice('The phone-number billing update is waiting for Stripe confirmation. No Twilio number has been purchased.');
          }
        } catch (billingFailure) {
          setError(errorMessage(billingFailure, 'Managed-number billing could not be started. No phone number was purchased.'));
        }
      } else {
        setError(errorMessage(caught, 'Twilio did not confirm that the phone number was ready.'));
      }
    } finally { numberActionLock.current = false; setBusy(''); }
  }

  async function connectExistingNumber() {
    if (!canAdmin) return;
    const result = await run('connect-number', () => moduleShellApi.callcommand.commercialConnectNumber({
      ...existingNumber,
      connectionType: numberPath === 'forward' ? 'forwarding' : existingNumber.connectionType,
      profileId: availableProfile?.id ?? null,
    }), 'The phone-number connection plan was saved. Complete the listed carrier steps before running the connection check.');
    if (result?.connectionPlan) setConnectionPlan(result.connectionPlan as Row);
  }

  async function releaseProviderNumber(item: Row) {
    if (!canAdmin || releasePhrase !== 'RELEASE NUMBER') return;
    const result = await run(`number-release:${item.id}`, () => moduleShellApi.callcommand.commercialReleaseNumber(item.id, {
      confirmRelease: true,
      confirmationText: releasePhrase,
    }), 'The number release is scheduled behind a recovery hold. Twilio still owns the number and billing remains active until final release is confirmed.');
    if (result) { setReleaseNumberId(''); setReleasePhrase(''); }
  }

  async function saveLineAssignment(line:Row,profileId:string,activeFlowId:string) {
    if (!canAdmin||busy||!Number.isSafeInteger(line.version)) return;
    return run('line-assignment',async()=>{
      const result=await moduleShellApi.callcommand.productUpdateChannel(line.id,{profileId,activeFlowId,expectedVersion:line.version}) as Row;
      if(result.channel?.id!==line.id||result.channel.profileId!==profileId||result.channel.activeFlowId!==activeFlowId) throw new Error('The exact incoming line assignment was not confirmed. Refresh before retrying.');
      return result;
    },'The selected phone line assignment was saved.');
  }
  async function archiveRoute(kind:'profile'|'flow',item:Row) {
    if (!canAdmin||busy) return;
    const result=await run(`archive:${item.id}`,async()=>{
      const saved=await (kind==='profile'?moduleShellApi.callcommand.productArchiveProfile(item.id):moduleShellApi.callcommand.productArchiveFlow(item.id)) as Row;
      if(saved.id!==item.id||saved.archived!==true) throw new Error('The archive was not confirmed. Refresh before retrying.');
      return saved;
    },'Unused configuration archived. Existing calls and ticket history are preserved.');
    if(result&&kind==='profile'&&editingAgentId===item.id)resetAgent();
    return result;
  }

  async function saveAgent() {
    if(!canWrite||busy||commercialUnavailable||!Object.hasOwn(fallbackGuidance,agent.fallbackBehavior)||editingAgentId&&(!editingAgentVersion||!agentBaseline))return;
    const createPayload = {
      name: agent.name, mode: 'receptionist', productMode: 'general', greeting: agent.greeting, tone: agent.tone, voice: agent.voice,
      businessName: agent.businessName, department: agent.department, primaryPurpose: agent.purpose, businessDescription: agent.businessDescription,
      languages: agent.languages.split(',').map(value => value.trim()).filter(Boolean), businessHoursDescription: agent.businessHours,
      fallbackBehavior: agent.fallbackBehavior,
      script: `You are the ${agent.department} receptionist for ${agent.businessName || 'this business'}. ${agent.purpose} ${agent.businessDescription} If uncertain, ${fallbackGuidance[agent.fallbackBehavior]}`,
      intakeSchema: [{ key: 'caller_name', label: 'your name', required: true }, { key: 'request', label: 'how we can help', required: true }, { key: 'urgency', label: 'how urgent this is', type: 'choice', options: ['low', 'normal', 'high', 'urgent'], required: true }],
    };
    const changed = (key: keyof typeof agent) => !agentBaseline || agent[key] !== agentBaseline[key];
    const updatePayload: Row = editingAgentId?{expectedVersion:editingAgentVersion}:{};
    if (changed('name')) updatePayload.name = agent.name;
    if (changed('greeting')) updatePayload.greeting = agent.greeting;
    if (changed('tone')) updatePayload.tone = agent.tone;
    if (changed('voice')) updatePayload.voice = agent.voice;
    if (changed('businessName')) updatePayload.businessName = agent.businessName;
    if (changed('department')) updatePayload.department = agent.department;
    if (changed('purpose')) updatePayload.primaryPurpose = agent.purpose;
    if (changed('businessDescription')) updatePayload.businessDescription = agent.businessDescription;
    if (changed('languages')) updatePayload.languages = agent.languages.split(',').map(value => value.trim()).filter(Boolean);
    if (changed('businessHours')) updatePayload.businessHoursDescription = agent.businessHours;
    if (changed('fallbackBehavior')) updatePayload.fallbackBehavior = agent.fallbackBehavior;
    if (['department', 'businessName', 'purpose', 'businessDescription', 'fallbackBehavior'].some(key => changed(key as keyof typeof agent))) {
      updatePayload.script = createPayload.script;
    }
    if(editingAgentId&&Object.keys(updatePayload).length===1)return;
    const operation = editingAgentId
      ? () => moduleShellApi.callcommand.productUpdateProfile(editingAgentId, updatePayload)
      : async () => {
          const created = await moduleShellApi.callcommand.productCreateProfile(createPayload) as Row;
          const profileId = created.profile?.id ?? created.id;
          if (!profileId) throw new Error('The saved receptionist was not confirmed. Refresh before creating another.');
          return created;
        };
    const result = await run('agent', operation, editingAgentId ? 'Receptionist settings updated.' : 'Receptionist created. Assign it to the intended number under incoming line setup.');
    if (result) resetAgent();
  }

  function editAgent(item: Row) {
    if (!isGeneralProduct(item)||!Number.isSafeInteger(item.version)||item.version<1||item.status==='archived') return;
    const defaults=newReceptionistDraft();
    const hydrated = {
      name: item.name ?? defaults.name,
      greeting: item.greeting ?? defaults.greeting,
      tone: item.personality ?? item.tone ?? defaults.tone,
      businessName: item.businessName ?? defaults.businessName,
      department: item.departmentName ?? defaults.department,
      purpose: item.agentPurpose ?? defaults.purpose,
      businessDescription: item.businessDescription ?? defaults.businessDescription,
      voice: item.voiceId ?? defaults.voice,
      languages: languageText(item, defaults.languages),
      businessHours: businessHoursText(item, ''),
      fallbackBehavior: Object.hasOwn(fallbackGuidance,item.fallbackBehavior??'')?item.fallbackBehavior:'voicemail',
    };
    setEditingAgentId(item.id);
    setEditingAgentVersion(item.version);
    setAgent(hydrated);
    setAgentBaseline(hydrated);
  }

  const workflowCreatePending=useRef<{tenant:string;requestId:string;name:string;description:string;template:keyof typeof TEMPLATES;confirmed:true}|null>(null);
  async function activateWorkflow() {
    if (!canAdmin||busy||commercialUnavailable) return;
    const tenant=getActiveTenantId()??'',name=flow.name.trim(),description=flow.description.trim();
    if(!tenant||!name)return;
    const prior=workflowCreatePending.current;
    if(prior&&prior.tenant!==tenant){workflowCreatePending.current=null;setError('Organization changed. Review saved workflows before creating a new configuration.');return;}
    if(prior&&(prior.name!==name||prior.description!==description||prior.template!==templateKey)){
      setError('An earlier workflow save is uncertain. Refresh the saved workflow list and retry that exact name and template first.');return;
    }
    const command=prior??{tenant,requestId:crypto.randomUUID(),name,description,template:templateKey,confirmed:true as const};
    workflowCreatePending.current=command;
    const result=await run('workflow',async()=>{
      const {tenant:scope,...body}=command;
      const response=await fetch('/api/modules/callcommand-ai/product/ticket-routing/published-workflows/create',{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':scope,'Content-Type':'application/json'},body:JSON.stringify(body)});
      const saved=await response.json();
      if(!response.ok||!response.headers.get('cache-control')?.includes('no-store')){
        if([400,403,404,409].includes(response.status))workflowCreatePending.current=null;
        throw Error(saved.error??'Exact workflow creation unavailable.');
      }
      if(getActiveTenantId()!==scope||!saved.flowId||saved.name!==name||saved.status!=='active'||saved.activeVersion!==1||saved.assigned!==false||saved.template!==templateKey)throw Error('Exact saved workflow unconfirmed. Refresh before retrying.');
      workflowCreatePending.current=null;return saved;
    },'Published workflow saved without changing any phone number. Assign it to the intended line and review its ticket destination.');
    if(result)setFlow(current=>({...current,name:TEMPLATES[templateKey].label+' workflow',description:TEMPLATES[templateKey].description}));
    return result;
  }

  function validateAlertSettings(): string | null {
    if (alerts.emailEnabled && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(alerts.email.trim())) return 'Enter a valid email recipient or turn off the email alert.';
    if (alerts.slackEnabled && !alerts.slackEndpointId) return 'Choose a connected Slack destination or turn off the Slack alert.';
    if (alerts.webhookEnabled && !alerts.webhookEndpointId) return 'Choose a configured webhook destination or turn off the webhook alert.';
    return null;
  }

  function alertActions(): Row[] {
    const actions: Row[] = [];
    if (alerts.email.trim()) actions.push({ actionType: 'email', enabled: alerts.emailEnabled, destination: alerts.email.trim(), subject: 'CallCommand follow-up' });
    if (alerts.slackEndpointId) actions.push({ actionType: 'slack', enabled: alerts.slackEnabled, endpointId: alerts.slackEndpointId });
    if (alerts.webhookEndpointId) actions.push({ actionType: 'webhook', enabled: alerts.webhookEnabled, endpointId: alerts.webhookEndpointId });
    return actions;
  }

  async function saveAlertSettings() {
    if(!canAdmin||!alertReady||!alertBinding||!alertConfirmed||busy){setError('Choose the exact saved number and review its current alert rule before saving.');return;}
    const alertError = validateAlertSettings();
    if (alertError) { setError(alertError); return; }
    await run(
      'alerts',
      async()=>{const saved=await moduleShellApi.callcommand.commercialUpsertAlertRule(alertBinding.lineId,{actions:alertActions(),expectedChannelVersion:alertBinding.channelVersion,expectedRuleVersion:alertBinding.ruleVersion,confirmed:true}) as Row;
        if(saved.rule?.conditionsJson?.channelId!==alertBinding.lineId||Number(saved.rule?.version)!==alertBinding.ruleVersion+1
          ||alerts.emailEnabled&&!rows(saved.rule?.actionsJson).some(a=>a.actionType==='email'&&a.enabled===true&&a.destination===alerts.email.trim()&&a.deliveryMode==='redacted-terminal-v1'))throw Error('Exact alert settings unconfirmed. Refresh the selected number before retrying.');
        setAlertConfirmed(false);return saved; },
      'Channel alert settings saved without rebuilding the assigned workflow.',
    );
  }

  async function createTransferTarget() {
    await run('transfer-target', () => moduleShellApi.callcommand.productCreateTarget({ kind: 'external', label: transfer.label, phone: transfer.phone }), 'Transfer destination saved as pending verification. It cannot receive live transfers yet.');
  }

  async function goLive() {
    if(!canAdmin||busy||!exactActivationReady||!activationConfirmed||!activeChannel||!assignedProfile||!activeFlow)return;
    setActivationConfirmed(false);
    await run('go-live', async () => {
      const saved=await moduleShellApi.callcommand.commercialUpdateRuntime({
        realtimeEnabled: true,
        activationChannelId: activeChannel.id,
        reviewedExistingLineActivation:true,confirmed:true,
        expectedChannelVersion:activeChannel.version,expectedProfileVersion:assignedProfile.version,expectedFlowVersion:activeFlow.activeVersion,
      }) as Row;
      if(saved.activationChannelId!==activeChannel.id||saved.runtime?.realtimeEnabled!==true||saved.providerActionConfirmed!==false)throw Error('Exact saved activation could not be confirmed. Refresh the selected number before retrying.');
      return saved;
    }, 'Realtime configuration enabled for the selected saved number. The existing organization call policy was retained. A completed controlled call is still required to confirm live delivery.');
  }

  async function requestLaneQuantity(quantity: number) {
    if (!canAdmin || busy) return;
    setBusy('lane-checkout'); setError(''); setNotice('');
    try {
      const result = await moduleShellApi.callcommand.commercialLaneCheckout({
        quantity,
        confirmPaidLaneQuantity: true,
        confirmCancelPaidLanes: quantity === 0,
        idempotencyKey: `callcommand-lane:${firstNumber(commercial, ['capacity.version']) ?? 0}:${quantity}`,
      }) as Row;
      const url = result.checkoutUrl ?? result.url;
      if (typeof url === 'string') {
        window.location.assign(url);
        return;
      }
      setNotice(quantity === 0
        ? 'Stripe accepted the request to cancel the dedicated paid-lane subscription at the end of its billing period. Paid capacity stays active until Stripe confirms cancellation.'
        : result.action === 'quantity_update_pending'
        ? `The desired total was submitted to Stripe. Capacity stays unchanged until Stripe confirms payment for ${quantity} additional lane${quantity === 1 ? '' : 's'}.`
        : 'The paid-lane request was accepted. Capacity remains unchanged until Stripe confirms payment.');
      try { await refresh(); }
      catch (refreshError) { setError(`The billing request was submitted, but the refreshed workspace could not be loaded: ${errorMessage(refreshError, 'refresh failed')}`); }
    } catch (caught) {
      setError(errorMessage(caught, 'The paid concurrent-lane request could not be completed.'));
    } finally { setBusy(''); }
  }

  async function refreshVisibleWorkspace() {
    if (busy) return;
    setBusy('refresh'); setError(''); setNotice('');
    try { await refresh(); setNotice('CallCommand setup and health status were refreshed.'); }
    catch (caught) { setError(errorMessage(caught, 'CallCommand could not refresh its current setup and health status.')); }
    finally { setBusy(''); }
  }

  if (loading) return <section style={{ ...panel, minHeight: 180, display: 'grid', placeItems: 'center' }} role="status"><span><Loader2 size={18} style={{ verticalAlign: -4, marginRight: 8 }}/>Loading your CallCommand workspace…</span></section>;

  const readOnlyNotice = !canWrite && !commercialUnavailable ? <div style={{ ...panel, borderColor: 'rgba(251,191,36,.4)', color: '#fde68a', marginBottom: space.md }}><ShieldCheck size={16} style={{ verticalAlign: -3, marginRight: 8 }}/>You have read-only access. You can review configuration, calls, usage, and health, but only an authorized organization member can make changes.</div> : null;

  return <section data-testid={`callcommand-commercial-${view}`} style={{ minWidth: 0, color: semantic.text }}>
    {readOnlyNotice}
    {error && <div role="alert" style={{ ...panel, borderColor: 'rgba(251,113,133,.5)', color: '#fda4af', marginBottom: space.md }}><AlertTriangle size={16} style={{ verticalAlign: -3, marginRight: 8 }}/>{error}</div>}
    {notice && <div role="status" style={{ ...panel, borderColor: 'rgba(52,211,153,.45)', color: '#6ee7b7', marginBottom: space.md }}><CheckCircle2 size={16} style={{ verticalAlign: -3, marginRight: 8 }}/>{notice}</div>}
    <section data-testid="banner-callcommand-provider" style={{ ...panel, display: view === 'setup' ? 'none' : 'flex', gap: 12, alignItems: 'center', marginBottom: space.lg, borderColor: voiceChecksPassed ? 'rgba(52,211,153,.45)' : 'rgba(251,191,36,.45)' }}>
      <span style={{ color: voiceChecksPassed ? '#34d399' : '#fbbf24' }}>{voiceChecksPassed ? <CheckCircle2 size={19}/> : <AlertTriangle size={19}/>}</span>
      <div style={{ flex: 1 }}><strong>{voiceChecksPassed ? 'Saved number and routing checks passed' : telephonyConfigured ? 'Twilio voice credentials configured; connection not verified' : 'Twilio voice setup not confirmed'}</strong><div style={{ color: semantic.textMuted, fontSize: fontSize.sm }}>{voiceChecksPassed ? 'These are saved provider and routing checks for the setup context, not a new live connection test. Review the exact number and receptionist workflow separately.' : 'Number inventory and Verify have separate requirements. Configuration, workflows, and call review remain available; review provider setup and connection checks before enabling live calls or transfers.'}</div></div>
    </section>
    {commercialUnavailable && <div role="status" style={{ ...panel, borderColor: 'rgba(251,191,36,.35)', color: '#fde68a', marginBottom: space.md }}>
      <p><AlertTriangle size={16} style={{ verticalAlign: -3, marginRight: 8 }}/>Current access, number pricing and readiness could not be verified. Setup changes and provider actions are paused until the workspace is refreshed. {product ? 'Your existing configuration is available to review.' : 'Your saved workspace has not loaded yet.'}</p>
      <button type="button" style={quiet} disabled={!!busy} onClick={() => void refreshVisibleWorkspace()}><RefreshCw size={14}/>{busy === 'refresh' ? 'Retrying workspace connection…' : 'Retry workspace connection'}</button>
    </div>}

    {view==='overview'&&<LineOperationsOverview lines={generalChannels} profiles={generalProfiles} flows={generalFlows}
      numbers={commercialNumbers} calls={generalCalls} verified={!commercialUnavailable&&!!commercial} canAdmin={canAdmin} canWrite={canWrite}
      runtimeConfigured={realtimeConfigured} busy={!!busy} hrefFor={hrefFor} onRefresh={()=>void refreshVisibleWorkspace()}/>}

    {view === 'overview' && <>
      {commercialProduct && <details style={{...panel,marginBottom:space.lg}}><summary style={{cursor:'pointer',fontWeight:750}}>Additional setup and operations recommendations</summary><div style={{marginTop:12}}>
        <CoreSuiteWorkdayBrief
          moduleId="callcommand-ai"
          eyebrow="Next best receptionist actions"
          brief={buildCallCommandWorkflowFocus(commercialProduct, readiness, reconciliationIssues, goLiveReady, canAdmin)}
          hrefFor={hrefFor}
        />
      </div></details>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(170px,1fr))', gap: space.md, marginBottom: space.lg }}>
        {[
          ['Recent calls today', generalCalls.filter(item => String(item.createdAt ?? '').slice(0, 10) === new Date().toISOString().slice(0, 10)).length, PhoneCall], ['Active calls', commercialProduct?.sessions.filter(item => !item.endedAt).length ?? 0, Radio],
          ['Recent recorded actions', commercialProduct?.actionRuns.length ?? 0, Activity], ['Available call lanes', firstNumber(commercial, ['capacity.available', 'concurrency.available']), Users],
        ].map(([label, value, Icon]: any) => <article key={label} style={panel}><Icon size={17} color="#2dd4bf"/><div style={{ fontSize: 27, fontWeight: 900, marginTop: 7 }}>{value === null ? '—' : value}</div><div style={{ color: semantic.textMuted, fontSize: 12 }}>{label}</div></article>)}
      </div>
      <details style={panel}><summary style={{cursor:'pointer',fontWeight:800}}>Detailed saved readiness checklist</summary><p style={{color:semantic.textMuted}}>These checks concern the currently displayed setup context. Review your exact number above before relying on any result.</p>
        <div style={{ display: 'grid', gap: 8 }}>{readiness.map(item => <div key={item.label} style={{ display: 'flex', gap: 10, padding: 11, border: '1px solid rgba(94,234,212,.13)', borderRadius: 9 }}><span style={{ color: item.ready ? '#34d399' : '#fbbf24' }}>{item.ready ? <CheckCircle2 size={17}/> : <AlertTriangle size={17}/>}</span><div><strong>{item.label}</strong><div style={{ color: semantic.textMuted, fontSize: 12, marginTop: 3 }}>{item.detail}</div></div></div>)}</div>
      </details>
    </>}

    {['setup','numbers','workflows'].includes(view)&&commercialProduct&&<LineAlertSettings product={commercialProduct} flow={flow} setFlow={setFlow} alerts={alerts} setAlerts={value=>{setAlerts(value);setAlertConfirmed(false);}} alertReady={alertReady} alertConfirmed={alertConfirmed} onAlertConfirm={setAlertConfirmed} endpoints={endpoints} canAdmin={canAdmin} busy={busy} onSaveAlerts={()=>void saveAlertSettings()}/>}
    {view === 'setup' && product && <CallCommandExistingLine lines={generalChannels} profiles={generalProfiles} flows={generalFlows}
      numbers={commercialNumbers} canAdmin={canAdmin&&!commercialUnavailable} disabled={!!busy||commercialUnavailable}
      runtimeConfigured={realtimeConfigured} isSavedReady={savedInboundRouteReady} onSave={saveLineAssignment} onRefresh={refresh} hrefFor={hrefFor}/>}
    {['setup','agents','workflows'].includes(view)&&product&&<UnusedRouteCleanup canAdmin={canAdmin&&!commercialUnavailable} disabled={!!busy||commercialUnavailable} onRefresh={refresh}/>}
    {view === 'setup' && product && <CallCommandSetup actorId={actorId} product={product} commercial={commercial} canAdmin={canAdmin} refresh={refresh} hrefFor={hrefFor}/>}
    {view === 'setup' && <details style={{ marginTop: 24 }}><summary style={{ cursor: 'pointer', padding: 14 }}>Advanced setup, existing numbers, and custom routing</summary><div style={{ display: 'grid', gap: space.lg }}>
      <section style={panel}><Heading icon={<PhoneCall/>} title="1. Choose your business number" subtitle="Get a new number, forward an existing line, or connect an existing provider account. Twilio purchases remain blocked until phone-number billing is active."/>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(230px,1fr))', gap: 10, marginBottom: 14 }}>{[
          ['new', 'Get New Number', 'Search current local or toll-free inventory. Searching creates no account or number; availability and your plan are checked before purchase.'],
          ['forward', 'Forward Existing', 'Keep the current carrier and create a forwarding plan.'],
          ['provider', 'Connect Provider', 'Transfer an existing Twilio number, connect SIP/PBX, or begin a controlled porting plan.'],
        ].map(([key, title, description]) => <button key={key} type="button" aria-pressed={numberPath === key} disabled={!!busy} onClick={() => { if (key === numberPath) return; resetNumberOffers(); setNumberPath(key as 'new'|'forward'|'provider'); setConnectionPlan(null); setExistingNumber(current => ({ ...current, connectionType: key === 'forward' ? 'forwarding' : current.connectionType === 'forwarding' ? 'twilio_transfer' : current.connectionType })); }} style={{ ...quiet, textAlign: 'left', alignItems: 'flex-start', background: numberPath === key ? 'rgba(16,185,129,.18)' : '#102630' }}><span><strong>{title}</strong><small style={{ display: 'block', color: semantic.textMuted, marginTop: 5, lineHeight: 1.4 }}>{description}</small></span></button>)}</div>
        {numberPath === 'new' ? <div style={{ display: 'grid', gap: 10 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(170px,1fr))', gap: 10 }}>
            <Field label="Number type"><select style={field} value={numberSearch.numberType} disabled={!!busy} onChange={event => editNumberSearch({ ...numberSearch, numberType: event.target.value as 'local'|'toll_free', areaCode: event.target.value === 'toll_free' ? '' : numberSearch.areaCode, locality: event.target.value === 'toll_free' ? '' : numberSearch.locality, region: event.target.value === 'toll_free' ? '' : numberSearch.region, postalCode: event.target.value === 'toll_free' ? '' : numberSearch.postalCode })}><option value="local">Local number</option><option value="toll_free">Toll-free number</option></select></Field>
            <Field label="Country"><select style={field} value={numberSearch.country} disabled={!!busy} onChange={event => editNumberSearch({ ...numberSearch, country: event.target.value })}><option value="US">United States</option></select></Field>
            {numberSearch.numberType === 'local' && <Field label="Area code"><input style={field} value={numberSearch.areaCode} inputMode="numeric" pattern="[0-9]{3}" placeholder="404" disabled={!!busy} onChange={event => editNumberSearch({ ...numberSearch, areaCode: event.target.value.replace(/\D/g, '').slice(0, 3) })}/></Field>}
            {numberSearch.numberType === 'local' && <Field label="City"><input style={field} value={numberSearch.locality} placeholder="Atlanta" disabled={!!busy} onChange={event => editNumberSearch({ ...numberSearch, locality: event.target.value })}/></Field>}
            {numberSearch.numberType === 'local' && <Field label="State"><input style={field} value={numberSearch.region} placeholder="GA" maxLength={2} disabled={!!busy} onChange={event => editNumberSearch({ ...numberSearch, region: event.target.value.replace(/[^A-Za-z]/g, '').toUpperCase().slice(0, 2) })}/></Field>}
            {numberSearch.numberType === 'local' && <Field label="ZIP code"><input style={field} value={numberSearch.postalCode} placeholder="30303" disabled={!!busy} onChange={event => editNumberSearch({ ...numberSearch, postalCode: event.target.value.replace(/[^0-9-]/g, '').slice(0, 10) })}/></Field>}
            <Field label="Digits or vanity pattern"><input style={field} value={numberSearch.contains} placeholder="555 or *NINJA*" disabled={!!busy} onChange={event => editNumberSearch({ ...numberSearch, contains: event.target.value.replace(/[^A-Za-z0-9*%+$]/g, '').slice(0, 16) })}/></Field>
            <button style={{ ...primary, alignSelf: 'end', ...disabledStyle(canAdmin && !busy) }} disabled={!canAdmin || !!busy || Boolean(numberSearch.areaCode && numberSearch.areaCode.length !== 3) || Boolean(numberSearch.region && numberSearch.region.length !== 2)} onClick={() => void searchNumbers()}><Search size={15}/>{busy === 'number-search' ? 'Searching live inventory…' : 'Search current inventory'}</button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(210px,1fr))', gap: 10 }}>
            <Field label="Receptionist for this number" hint={generalProfiles.length === 0 ? 'CallCommand will create an AI Receptionist automatically.' : generalProfiles.length > 1 ? 'Required when more than one receptionist exists.' : undefined}><select style={field} value={provisionProfileId} onChange={event => setProvisionProfileId(event.target.value)}><option value="">{generalProfiles.length === 0 ? 'Create AI Receptionist' : 'Choose receptionist'}</option>{generalProfiles.filter(item => item.status === 'active').map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>
            <Field label="Published workflow" hint={generalFlows.filter(item => item.status === 'active').length === 0 ? 'CallCommand will create and publish General Reception automatically.' : undefined}><select style={field} value={provisionFlowId} onChange={event => setProvisionFlowId(event.target.value)}><option value="">{generalFlows.filter(item => item.status === 'active').length === 0 ? 'Create General Reception' : 'Choose workflow'}</option>{generalFlows.filter(item => item.status === 'active').map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>
          </div>
        </div> : <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(210px,1fr))', gap: 10 }}><Field label="Business phone number" hint="Use the country code, for example +1 555 123 4567."><input data-testid="input-callcommand-channel-phone" style={field} value={existingNumber.phone} placeholder="+1 555 123 4567" onChange={event => setExistingNumber({ ...existingNumber, phone: event.target.value.replace(/[\s()-]/g, '') })}/></Field>{numberPath === 'provider' && <Field label="Provider connection"><select style={field} value={existingNumber.connectionType} onChange={event => setExistingNumber({ ...existingNumber, connectionType: event.target.value })}><option value="twilio_transfer">Transfer an existing Twilio number</option><option value="sip">Connect VoIP or PBX</option><option value="port">Begin number porting</option></select></Field>}<button data-testid="button-callcommand-connect-number" style={{ ...primary, alignSelf: 'end', ...disabledStyle(canAdmin && /^\+[1-9]\d{7,14}$/.test(existingNumber.phone)) }} disabled={!canAdmin || !!busy || !/^\+[1-9]\d{7,14}$/.test(existingNumber.phone)} onClick={() => void connectExistingNumber()}><ArrowRight size={15}/>{numberPath === 'forward' ? 'Save forwarding plan' : 'Save connection plan'}</button></div>}
        {(connectionPlan ?? selectedCommercialNumber?.connectionPlan) && <div style={{ marginTop: 14, padding: 13, border: '1px solid rgba(251,191,36,.35)', borderRadius: 9 }}><strong>Carrier action required</strong><p style={{ color: semantic.textMuted, fontSize: 13 }}>Saving this plan does not connect the number. Complete each carrier step, then run the connection check.</p><ol>{(Array.isArray((connectionPlan ?? selectedCommercialNumber?.connectionPlan)?.instructions) ? (connectionPlan ?? selectedCommercialNumber?.connectionPlan).instructions : []).map((instruction: unknown, index: number) => <li key={index}>{String(instruction)}</li>)}</ol></div>}
        {availableNumbers.some(item=>commercialOfferCurrent(item,numberSearch,getActiveTenantId())) && <div role="status" aria-live="polite" style={{ display: 'grid', gap: 8, marginTop: 14 }}><label style={{ padding: 11, border: '1px solid rgba(251,191,36,.35)', borderRadius: 9, color: '#fde68a', display: 'flex', gap: 9, alignItems: 'flex-start' }}><input type="checkbox" checked={numberChargeConfirmed} disabled={!canAdmin || !!busy} onChange={event => setNumberChargeConfirmed(event.target.checked)}/><span>I authorize this Twilio purchase and understand that the first local number is included in CallCommand billing, while additional local numbers and every toll-free number require a paid OperatorOS number add-on. Twilio usage charges remain separate.</span></label>{availableNumbers.filter(item=>commercialOfferCurrent(item,numberSearch,getActiveTenantId())).map(item => { const phone = item.phoneE164 ?? item.phone ?? item.number; const location = [item.locality, item.region, item.postalCode].filter(Boolean).join(', '); return <div key={item.id ?? phone} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: 11, border: '1px solid rgba(94,234,212,.14)', borderRadius: 9, flexWrap: 'wrap' }}><div style={{ flex: 1, minWidth: 210 }}><strong>{phone}</strong><div style={{ color: semantic.textMuted, fontSize: 12, marginTop: 4 }}>{item.numberType === 'toll_free' ? 'Toll-free' : location || 'Local'} · {item.capabilities?.voice ? 'Voice ready' : 'Voice capability unavailable'}</div><div style={{ color: semantic.textMuted, fontSize: 12, marginTop: 4 }}>{providerPriceText(item)}</div></div><button aria-label={`Choose and provision ${phone}`} style={{ ...primary, ...disabledStyle(canAdmin && !busy && numberChargeConfirmed && item.capabilities?.voice === true) }} disabled={!canAdmin || !!busy || !numberChargeConfirmed || item.capabilities?.voice !== true} onClick={() => void provisionNumber(item)}><Plus size={14}/>{busy === `provision:${item.id ?? phone}` ? 'Provisioning…' : 'Choose and provision'}</button></div>; })}</div>}
      </section>

      <AgentEditor agent={agent} setAgent={setAgent} canWrite={canWrite&&!commercialUnavailable} busy={busy} editing={Boolean(editingAgentId)} affectedLines={editingAgentId?assignedLines(generalChannels,editingAgentId,'profile').map(lineLabel):[]} onReset={resetAgent} onSave={() => void saveAgent()}/>
      <WorkflowEditor hrefFor={hrefFor} product={commercialProduct} flow={flow} setFlow={setFlow} templateKey={templateKey} setTemplateKey={key => { setTemplateKey(key); setFlow(current => ({ ...current, name: `${TEMPLATES[key].label} workflow`, description: TEMPLATES[key].description })); }} canAdmin={canAdmin} busy={busy} onActivate={() => void activateWorkflow()}/>
      <TransferAndTest transfer={transfer} setTransfer={setTransfer} product={commercialProduct} verificationCode={verificationCode} setVerificationCode={setVerificationCode} canWrite={canWrite} canAdmin={canAdmin} onRefresh={refresh} busy={busy} onCreateTarget={() => void createTransferTarget()} onStartVerification={item => void verifyTransfer(item,'start')} onCheckVerification={item => void verifyTransfer(item,'check')}/>
      <ReadinessPanel readiness={readiness} goLiveReady={exactActivationReady} lines={generalChannels.filter(assignableLine)} selectedLineId={activationLineId} onSelectLine={id=>{setActivationConfirmed(false);setActivationLineId(id);}} confirmed={activationConfirmed} onConfirm={setActivationConfirmed} canAdmin={canAdmin} busy={busy} onGoLive={() => void goLive()}/>
    </div></details>}

    {view === 'numbers' && <NumberManagement
      numbers={displayedNumbers}
      hrefFor={hrefFor}
      profiles={generalProfiles}
      flows={generalFlows}
      issues={reconciliationIssues}
      canAdmin={canAdmin}
      busy={busy}
      releaseNumberId={releaseNumberId}
      releasePhrase={releasePhrase}
      onAdd={() => router.push(hrefFor('/setup'))}
      onHealth={item => void run(`number-health:${item.id}`, () => moduleShellApi.callcommand.commercialNumberHealth(item.id), 'Number health check completed.')}
      onRepair={item => void run(`number-repair:${item.id}`, () => moduleShellApi.callcommand.commercialRepairNumber(item.id), 'Phone routing repair and health check completed.')}
      onStartRelease={item => { setReleaseNumberId(String(item.id)); setReleasePhrase(''); }}
      onRelease={item => void releaseProviderNumber(item)}
      onCancelRelease={item => void run(`number-release-cancel:${item.id}`, () => moduleShellApi.callcommand.commercialCancelNumberRelease(item.id), 'The scheduled release was canceled before Twilio released the number. Run a health check or repair before returning the line to service.')}
      onExecuteRelease={item => void run(`number-release-execute:${item.id}`, () => moduleShellApi.callcommand.commercialExecuteNumberRelease(item.id), 'Twilio confirmed the number release; OperatorOS is updating the billed number count.')}
      onReleasePhrase={setReleasePhrase}
      onCloseRelease={() => { setReleaseNumberId(''); setReleasePhrase(''); }}
    />}

    {view === 'agents' && <div style={{ display: 'grid', gap: space.lg }}>
      <RoutingAssignments lines={generalChannels} profiles={generalProfiles} flows={generalFlows} canAdmin={canAdmin&&!commercialUnavailable} busy={!!busy} onSave={saveLineAssignment} onRefresh={refreshVisibleWorkspace}/>
      <section style={panel}><Heading icon={<Bot/>} title="Saved receptionists" subtitle="Assigned receptionists are the defaults for their listed numbers. Available receptionists are not answering those calls."/>
        <div style={{display:'grid',gap:8}}>{generalProfiles.length?generalProfiles.map(item=>{const attached=assignedLines(generalChannels,String(item.id),'profile');return <article key={item.id} style={{display:'flex',gap:10,alignItems:'center',flexWrap:'wrap',padding:11,border:'1px solid rgba(94,234,212,.14)',borderRadius:9}}>
          <div style={{flex:'1 1 200px',minWidth:0,overflowWrap:'anywhere'}}><strong>{item.name}</strong><div style={{color:semantic.textMuted,fontSize:12}}>{item.greeting}</div>{attached.map(number=><div key={number.id}>Default for {lineLabel(number)}</div>)}{!attached.length&&<small>No incoming number uses this receptionist.</small>}</div>
          <Badge tone={attached.length?'good':'neutral'}>{attached.length?'Assigned default':item.status==='active'?'Available':words(item.status)}</Badge>
          <button aria-label={`Edit receptionist ${item.name}`} style={{...quiet,padding:'7px 10px'}} disabled={!canWrite||!!busy} onClick={()=>editAgent(item)}>Edit</button>
          {item.status==='active'&&canAdmin&&!commercialUnavailable&&generalChannels.some(assignableLine)&&<a style={quiet} href={hrefFor('/setup')+'?'+new URLSearchParams({stage:'assignment',assignment:'profile',configuration:String(item.id)})}>Assign this receptionist</a>}
          <ArchiveRouteButton kind="receptionist" item={item} canAdmin={canAdmin&&!commercialUnavailable} busy={!!busy} bound={attached.length>0} onArchive={()=>archiveRoute('profile',item)}/>
        </article>;}):<span>No general-purpose receptionist is available.</span>}</div>
        {allGeneralProfiles.some(x=>x.status==='archived')&&<details><summary>Archived receptionists ({allGeneralProfiles.filter(x=>x.status==='archived').length})</summary><ul>{allGeneralProfiles.filter(x=>x.status==='archived').map(x=><li key={x.id}>{x.name} — history retained</li>)}</ul></details>}
      </section><AgentEditor agent={agent} setAgent={setAgent} canWrite={canWrite&&!commercialUnavailable} busy={busy} editing={Boolean(editingAgentId)} affectedLines={editingAgentId?assignedLines(generalChannels,editingAgentId,'profile').map(lineLabel):[]} onReset={resetAgent} onSave={()=>void saveAgent()}/>
    </div>}

    {view === 'workflows' && <div style={{display:'grid',gap:space.lg}}>
      <RoutingAssignments lines={generalChannels} profiles={generalProfiles} flows={generalFlows} canAdmin={canAdmin&&!commercialUnavailable} busy={!!busy} onSave={saveLineAssignment} onRefresh={refreshVisibleWorkspace}/>
      <section style={panel}><Heading icon={<GitBranch/>} title="Published workflows" subtitle="A published workflow is available to assign. Incoming calls use only the workflow linked to their exact number."/>
        <div style={{display:'grid',gap:8}}>{generalFlows.length?generalFlows.map(item=>{const attached=assignedLines(generalChannels,String(item.id),'flow');return <article key={item.id} style={{display:'flex',gap:10,alignItems:'center',flexWrap:'wrap',padding:11,border:'1px solid rgba(94,234,212,.14)',borderRadius:9}}>
          <div style={{flex:'1 1 200px',minWidth:0,overflowWrap:'anywhere'}}><strong>{item.name}</strong><div style={{color:semantic.textMuted,fontSize:12}}>{item.status==='active'?`Published revision ${item.activeVersion??item.version}`:'Draft'} · {attached.length} assigned number(s)</div>{attached.map(number=>{const health=displayedNumbers.find(x=>x.id===number.id)??number;return <div key={number.id} style={{color:semantic.textMuted,fontSize:12,marginTop:4}}>{lineLabel(number)}: {savedInboundRouteReady(health)?'Assigned; saved line checks ready':'Assigned; line checks not ready'}</div>;})}{!attached.length&&<small>Unassigned — no incoming number uses this workflow</small>}</div>
          <Badge tone={attached.length?'good':'neutral'}>{attached.length?'Assigned default':item.status==='active'?'Published / available':words(item.status)}</Badge>
          {item.status==='active'&&Number.isSafeInteger(item.activeVersion)&&item.activeVersion>0&&canAdmin&&!commercialUnavailable&&generalChannels.some(assignableLine)&&<a style={quiet} href={hrefFor('/setup')+'?'+new URLSearchParams({stage:'assignment',assignment:'flow',configuration:String(item.id)})}>Assign this workflow</a>}
          {item.status==='active'&&canAdmin&&!commercialUnavailable&&<ConfigurationLabel key={String(item.id)+':label:'+String(item.version)} kind="workflow" item={item} disabled={!!busy} onRefresh={refreshVisibleWorkspace}/>}
          <ArchiveRouteButton kind="workflow" item={item} canAdmin={canAdmin&&!commercialUnavailable} busy={!!busy} bound={attached.length>0} onArchive={()=>archiveRoute('flow',item)}/>
          {item.status==='active'&&canAdmin&&!commercialUnavailable&&<ArchivedWorkflowDraftCopy key={String(item.id)+':alternate:'+String(item.activeVersion??item.version)} tenant={getActiveTenantId()??''} row={{id:String(item.id)}} published disabled={!!busy} onRefresh={refreshVisibleWorkspace}/>}
          {item.status==='draft'&&!attached.length&&canAdmin&&!commercialUnavailable&&<PublishBasicDraft key={String(item.id)+':draft:'+String(item.version)} item={item} disabled={!!busy} onRefresh={refreshVisibleWorkspace}/>}
        </article>;}):<span>No general-purpose workflow is available.</span>}</div>
        {allGeneralFlows.some(x=>x.status==='archived')&&<details><summary>Archived workflows ({allGeneralFlows.filter(x=>x.status==='archived').length})</summary><ul>{allGeneralFlows.filter(x=>x.status==='archived').map(x=><li key={x.id}>{x.name} — revisions and history retained</li>)}</ul></details>}
      </section>
      <WorkflowEditor hrefFor={hrefFor} product={commercialProduct} flow={flow} setFlow={setFlow} templateKey={templateKey} setTemplateKey={key=>{setTemplateKey(key);setFlow(current=>({...current,name:`${TEMPLATES[key].label} workflow`,description:TEMPLATES[key].description}));}} canAdmin={canAdmin} busy={busy} onActivate={()=>void activateWorkflow()}/>
    </div>}
    {view === 'calls' && <CallsWorkspace historyVerified={Boolean(commercialProduct)&&!commercialUnavailable} hasLiveCalls={generalCalls.length>0} recordId={recordId} onRefresh={()=>void refreshVisibleWorkspace()} calls={callRows} query={callQuery} setQuery={setCallQuery} selectedCallId={selectedCallId} setSelectedCallId={id => { historyReview.current=null; setSelectedCallId(id); router.push(hrefFor(`/calls/${id}`)); }}
      reviewHere={id=>{const tenant=getActiveTenantId();if(!tenant||!/^[a-f0-9-]{36}$/i.test(id))return;historyReview.current={id,tenant};setSelectedCallId(id);}} detail={callDetail} detailLoading={callDetailLoading} canWrite={canWrite} canAdmin={canAdmin} busy={busy} numbers={commercialUnavailable?[]:displayedNumbers} hrefFor={hrefFor}/>}

    {view === 'actions'&&canAdmin&&<CallTicketReviewWorkday disabled={!!busy||commercialUnavailable} hrefFor={hrefFor}/>}
    {view === 'actions'&&canAdmin&&<NativeTicketResolutionWorkday disabled={!!busy||commercialUnavailable} hrefFor={hrefFor}/>}
    {view === 'actions'&&canAdmin&&<ExternalTicketDeliveryWorkday disabled={!!busy||commercialUnavailable} hrefFor={hrefFor}/>}
    {view === 'actions'&&canWrite&&<CallCommandCallerWorkday canAdmin={canAdmin} disabled={!!busy||commercialUnavailable} hrefFor={hrefFor}/>}
    {view === 'actions'&&canWrite&&<CallCommandInvestigationWorkday disabled={!!busy||commercialUnavailable} canAdmin={canAdmin} hrefFor={hrefFor}/>}
    {view === 'actions' && <FollowUpWorkspace product={commercialProduct} canWrite={canWrite} busy={busy} hrefFor={hrefFor} onAdvance={(type, item) => void run(`work:${item.id}`, () => moduleShellApi.callcommand.productUpdateObject(type, item.id, { status: type === 'leads' ? 'contacted' : 'completed' }), `${type === 'leads' ? 'Lead' : type === 'tickets' ? 'Ticket' : 'Task'} updated.`)}/>}

    {view === 'usage' && <><OrganizationBusyPolicy key={'busy-policy:'+String(getActiveTenantId())} canAdmin={canAdmin&&!commercialUnavailable} disabled={!!busy||commercialUnavailable} onRefresh={refresh}/><UsageWorkspace commercial={commercial} lanePrice={lanePrice} canAdmin={canAdmin} busy={busy} onCheckout={quantity => void requestLaneQuantity(quantity)}/></>}

    {view === 'health' && <section style={panel}><Heading icon={<HeartPulse/>} title="Health and go-live readiness" subtitle="Check number ownership, incoming call routing, billing, the receptionist, its workflow, and the live conversation service. A disconnected number is never removed automatically." action={<div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}><button style={quiet} disabled={!!busy} onClick={() => void refreshVisibleWorkspace()}><RefreshCw size={14}/>{busy === 'refresh' ? 'Refreshing…' : 'Refresh'}</button><button style={quiet} disabled={!canAdmin || !!busy} onClick={() => void run('number-reconcile', () => moduleShellApi.callcommand.commercialReconcileNumbers({ autoRepair: false }), 'Checked phone-number inventory, routing, billing, and stalled setup. No changes were made.')}><ShieldCheck size={14}/>{busy === 'number-reconcile' ? 'Checking…' : 'Check connections'}</button><button style={primary} disabled={!canAdmin || !!busy} onClick={() => void run('number-reconcile-repair', () => moduleShellApi.callcommand.commercialReconcileNumbers({ autoRepair: true }), 'Safe routing fixes completed. Anything that could disconnect a number still needs manual review.')}><RefreshCw size={14}/>Repair safe connection issues</button></div>}/><CallCommandRealtimeHealth health={realtimeEvidence} href={hrefFor('/calls')}/><div style={{ display: 'grid', gap: 9, marginTop: 12 }}>{readiness.map(item => <div key={item.label} style={{ padding: 12, border: '1px solid rgba(94,234,212,.14)', borderRadius: 9, display: 'flex', gap: 10 }}><span style={{ color: item.ready ? '#34d399' : '#fbbf24' }}>{item.ready ? <CheckCircle2 size={17}/> : <AlertTriangle size={17}/>}</span><div><strong>{item.label}</strong><div style={{ color: semantic.textMuted, fontSize: 12, marginTop: 4 }}>{item.detail}</div></div></div>)}</div>{reconciliationIssues.length > 0 && <div style={{ marginTop: 16 }}><h3 style={{ fontSize: 14 }}>Connection issues needing review</h3><div style={{ display: 'grid', gap: 7 }}>{reconciliationIssues.map(issue => <div key={issue.id} style={{ padding: 10, border: '1px solid rgba(251,113,133,.35)', borderRadius: 8 }}><strong>{words(issue.issueType) || 'Connection issue'}</strong><div style={{ color: semantic.textMuted, fontSize: 12, marginTop: 3 }}>{issue.safeAutoRepair ? 'A safe repair is available.' : 'Manual review is required; CallCommand will not disconnect or remove anything automatically.'} · {friendlyCallStatus(issue.status)}</div></div>)}</div></div>}</section>}
  </section>;
}

/** A line-first desk, not a second provider configuration wizard. Its primary
 * actions open the existing exact signed setup controls with a selected line. */
function LineOperationsOverview({lines,profiles,flows,numbers,calls,verified,canAdmin,canWrite,runtimeConfigured,busy,hrefFor,onRefresh}:{
 lines:Row[];profiles:Row[];flows:Row[];numbers:Row[];calls:Row[];verified:boolean;canAdmin:boolean;canWrite:boolean;
 runtimeConfigured:boolean;busy:boolean;hrefFor:(path:string)=>string;onRefresh:()=>void;
}){
 const tenant=getActiveTenantId()??'',eligible=lines.filter(assignableLine),retired=lines.filter(line=>!assignableLine(line)&&line.routingMode!=='msp');
 const [selected,setSelected]=useState('');
 useEffect(()=>setSelected(''),[tenant]);
 const line=eligible.find(l=>String(l.id)===selected)??(eligible.length===1&&!selected?eligible[0]:undefined);
 const profile=line&&profiles.find(p=>p.id===line.profileId&&p.status==='active');
 const flow=line&&flows.find(f=>f.id===line.activeFlowId&&f.status==='active'&&Number.isSafeInteger(f.activeVersion)&&f.activeVersion>0);
 const exact=line&&numbers.find(n=>n.id===line.id&&n.profileId===line.profileId&&n.activeFlowId===line.activeFlowId);
 const savedReady=verified&&!!exact&&savedInboundRouteReady(exact);
 const latest=line&&calls.filter(c=>c.channelId===line.id&&c.direction==='inbound').sort((a,b)=>String(b.createdAt??'').localeCompare(String(a.createdAt??'')))[0];
 const path=(stage:'assignment'|'receptionist'|'answering'|'destination'|'security'|'evidence')=>hrefFor('/setup')+'?'+new URLSearchParams({line:String(line?.id??''),stage}).toString();
 const actionStyle={...quiet,minHeight:44,textDecoration:'none',whiteSpace:'normal' as const};
 const savedRouting=lineRoutingSummary(verified?line:undefined,flow);
 const nextStage=!profile||!flow?'assignment':savedRouting.callerNeedsReview?'security':!savedReady||!runtimeConfigured?'evidence':savedRouting.destinationNeedsReview?'destination':'answering';
 const facts=[
  {icon:Bot,label:'Default receptionist',value:profile?.name??'No available assignment',ready:!!profile,stage:'receptionist' as const},
  {icon:GitBranch,label:'Default workflow',value:flow?flow.name+' - revision '+flow.activeVersion:'No published assignment',ready:!!flow,stage:'assignment' as const},
  {icon:PhoneCall,label:'Saved phone checks',value:!verified?'Refresh required':savedReady?'Checks passed':'Review required',ready:savedReady,stage:'evidence' as const},
 ];
 return <section aria-label="CallCommand business line operations" style={{...panel,padding:0,overflow:'hidden',marginBottom:space.lg}}>
   <div style={{padding:'clamp(18px,3vw,30px)',backgroundImage:'linear-gradient(90deg,rgba(3,13,19,.98) 0%,rgba(5,27,29,.87) 55%,rgba(3,13,19,.50)),url(/app-brand/callcommand-ai-hero.webp)',backgroundSize:'cover',backgroundPosition:'center right',minWidth:0}}>
    <div style={{display:'flex',gap:11,alignItems:'center',marginBottom:14}}><span aria-hidden="true" style={{height:44,width:44,flexShrink:0,background:'center / contain no-repeat url(/app-brand/callcommand-ai-mark.svg)'}}/>
     <span style={{fontWeight:850,letterSpacing:'.12em',fontSize:12,color:'#99f6e4'}}>CALLCOMMAND AI / BUSINESS LINE DESK</span></div>
    <h2 style={{fontSize:'clamp(23px,4vw,34px)',margin:0,lineHeight:1.14}}>Your business phone. One clear workflow.</h2>
    <p style={{maxWidth:520,lineHeight:1.5,color:'#c9e5e3'}}>Choose the exact number first. See who answers, where requests go, and what the saved call records establish. No simulated calls.</p>
    <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
      <a style={{...primary,minHeight:44,textDecoration:'none'}} href={hrefFor('/actions')}><Activity size={17}/>Caller follow-up workday</a>
      <a style={actionStyle} href={hrefFor('/calls')}><PhoneCall size={16}/>Actual call history</a>
      <button style={actionStyle} disabled={busy} onClick={onRefresh}><RefreshCw size={15}/>Refresh saved status</button>
    </div>
   </div>
   <div style={{display:'grid',gap:12,padding:'clamp(12px,2vw,20px)',minWidth:0}}>
    {eligible.length===0?<div>{verified?<><h3>No current business number configured</h3><p>Start with a business number you already own, or use the approved new-number setup. Saving a plan does not place or activate a call.</p><a href={hrefFor('/setup')} style={actionStyle}>Set up a business number</a></>:<p role="status">Current saved number status is unavailable. Refresh before beginning another setup.</p>}</div>:<>
     <label style={{display:'grid',gap:6,fontWeight:750}}>Select your business line
      <select style={{...field,minHeight:44}} value={line?.id??''} disabled={busy||!verified} onChange={e=>setSelected(e.target.value)}><option value="">Choose a saved number</option>{eligible.map(l=><option key={l.id} value={l.id}>{lineLabel(l)}</option>)}</select>
     </label>
     {!line?<p style={{margin:0,color:semantic.textMuted}}>Choose one saved number; there is no organization-wide default assumed here.</p>:<>
      <div style={{display:'flex',flexWrap:'wrap',alignItems:'center',gap:8}}><strong style={{flex:'1 1 160px',overflowWrap:'anywhere'}}>{lineLabel(line)}</strong><Badge tone={savedReady?'good':'warn'}>{savedReady?'Saved checks passed':'Setup or connection review needed'}</Badge></div>
      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,160px),1fr))',gap:8}}>{facts.map(f=><article key={f.label} style={{border:'1px solid #2a4a50',borderRadius:10,padding:12,minWidth:0,overflowWrap:'anywhere',background:'#08151d'}}>
       <f.icon size={19} color="#5eead4"/><p style={{margin:'7px 0 4px',fontSize:12,color:semantic.textMuted}}>{f.label}</p><strong>{String(f.value)}</strong>
       {canAdmin&&verified&&<div style={{marginTop:8}}><a style={{color:'#99f6e4'}} href={path(f.stage==='receptionist'&&!profile?'assignment':f.stage)} aria-label={'Review exact '+f.label.toLowerCase()}>Review exact setting</a></div>}
      </article>)}</div>
      <div style={{padding:12,border:'1px solid #2a4a50',borderRadius:10,background:'#071b23',display:'grid',gap:8}}>
       <strong>From first answer to completed work</strong>
       <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,155px),1fr))',gap:8}}><div><small>Preferred ticket destination</small><div><strong>{savedRouting.destination}</strong></div></div><div><small>Caller identity matching</small><div><strong>{savedRouting.callerStatus}</strong></div></div></div>
       <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,155px),1fr))',gap:8}}>
        {canAdmin&&verified&&<a style={{...primary,minHeight:44,textDecoration:'none'}} href={path(nextStage)}>{nextStage==='assignment'?'1. Finish answering defaults':nextStage==='evidence'?'Review blocked saved checks':nextStage==='security'?'Review caller matching before reception':nextStage==='destination'?'Choose current ticket destination':'1. Review answering behavior'}</a>}
        {canAdmin&&verified&&flow&&<a style={actionStyle} href={path('destination')}>2. Choose ticket destination</a>}
        {canAdmin&&verified&&flow&&<a style={actionStyle} href={path('security')}>Caller identity settings</a>}
        <a style={actionStyle} href={hrefFor('/actions')}>3. Review caller requests</a>
       </div>
       {!canAdmin&&<small>Configuration changes require an authorized administrator; current history and permitted work remain accessible.</small>}
       <p style={{margin:0,color:semantic.textMuted}}>A configured destination is not a delivered ticket. A confirmed caller request is not proof that a person was contacted.</p>
      </div>
      <div style={{padding:12,border:'1px solid #2a4a50',borderRadius:10,display:'grid',gap:8}}><strong>Latest inbound call from the recent saved history</strong>
       {verified&&latest?<><span>{carrierHistoryOutcome(latest)} / {aiHistoryOutcome(latest)}{transferHistoryOutcome(latest)?' / '+transferHistoryOutcome(latest):''}</span><a style={{color:'#99f6e4'}} href={hrefFor('/calls/'+encodeURIComponent(String(latest.id)))}>Open exact call record</a></>:<span>{verified?'No inbound call in this recent snapshot. Open full history; this is not proof that no calls exist.':'Current history is not verified.'}</span>}
       {verified&&/^[a-f0-9-]{36}$/i.test(String(line.id))&&<a style={actionStyle} href={hrefFor('/calls?line='+encodeURIComponent(String(line.id)))}>Open all saved calls for this number</a>}
       {canAdmin&&verified&&<IncomingLineEvidence key={tenant+':'+line.id+':'+line.version} line={line} canAdmin={canAdmin} disabled={busy} hrefFor={hrefFor}/>}
       <small>Realtime configuration {runtimeConfigured&&verified?'present':'not confirmed'}. Saved configuration and historical status do not guarantee a successful live call.</small>
      </div>
     </>}
    </>}
    {retired.length>0&&<details><summary>Retired or unavailable saved numbers ({retired.length})</summary><p>These are not available for new routing setup. Historical calls remain in history.</p><ul>{retired.map(l=><li key={l.id}>{lineLabel(l)} - {words(l.lifecycleState??l.status)}</li>)}</ul><a href={hrefFor('/calls')}>Review historical calls</a></details>}
    {!canWrite&&verified&&<small>Read-only workspace; no saved configuration controls are enabled.</small>}
   </div>
 </section>;
}

function savedInboundRouteReady(number: Row): boolean {
  const billingReady = ['included','active'].includes(String(number.billingStatus)) ||
    (number.billingStatus==='grace_period' && !!number.billingGraceExpiresAt && new Date(number.billingGraceExpiresAt).getTime()>Date.now());
  return number.status==='active' && number.lifecycleState==='ACTIVE' && number.providerReady===true &&
    number.providerNumberStatus==='active' && !!number.providerVerifiedAt &&
    number.healthStatus==='healthy' && !!number.healthCheckedAt &&
    !!number.profileId && number.profileReady===true && !!number.activeFlowId && number.workflowReady===true && billingReady;
}



function NumberManagement({
  numbers, profiles, flows, issues, canAdmin, busy, releaseNumberId, releasePhrase,hrefFor,
  onAdd, onHealth, onRepair, onStartRelease, onRelease, onCancelRelease,
  onExecuteRelease, onReleasePhrase, onCloseRelease,
}: {
  numbers: Row[];
  hrefFor:(path:string)=>string;
  profiles: Row[];
  flows: Row[];
  issues: Row[];
  canAdmin: boolean;
  busy: string;
  releaseNumberId: string;
  releasePhrase: string;
  onAdd: () => void;
  onHealth: (item: Row) => void;
  onRepair: (item: Row) => void;
  onStartRelease: (item: Row) => void;
  onRelease: (item: Row) => void;
  onCancelRelease: (item: Row) => void;
  onExecuteRelease: (item: Row) => void;
  onReleasePhrase: (value: string) => void;
  onCloseRelease: () => void;
}) {
  return <section style={panel}>
    <Heading
      icon={<PhoneCall/>}
      title="Your phone numbers"
      subtitle="Incoming calls use the receptionist and workflow linked to the exact number dialed. There is no organization-wide default. Saved connection checks are not proof of a completed AI conversation."
      action={<button style={quiet} onClick={onAdd}><Plus size={14}/>Add or connect</button>}
    />
    <div style={{ display: 'grid', gap: 9 }}>
      {numbers.length ? numbers.map(item => {
        const label = item.friendlyName ?? item.name ?? item.phoneMasked ?? 'Business number';
        const lifecycle = String(item.lifecycleState ?? (item.healthStatus === 'healthy' ? 'ACTIVE' : 'ACTION_REQUIRED'));
        const canRelease = item.acquisitionMode === 'platform_provisioned' && lifecycle !== 'RELEASED' && lifecycle !== 'RELEASE_PENDING';
        const releaseAt = item.releaseScheduledAt ? new Date(item.releaseScheduledAt) : null;
        const holdElapsed = Boolean(releaseAt && releaseAt.getTime() <= Date.now());
        const active = lifecycle === 'ACTIVE';
        const itemIssues = issues.filter(issue => String(issue.channelId ?? '') === String(item.id));
        const healthTone = active && item.healthStatus === 'healthy' ? 'good' : lifecycle === 'RELEASED' ? 'neutral' : 'warn';
        return <article key={item.id} style={{ padding: 12, border: '1px solid rgba(94,234,212,.14)', borderRadius: 10 }}>
          <div style={{ display: 'flex', gap: 9, alignItems: 'center', flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 210 }}>
              <strong>{label}</strong>
              <div style={{ color: semantic.textMuted, fontSize: 12, marginTop: 3 }}>{item.phoneMasked ?? item.phoneE164 ?? 'Number hidden'} · {item.numberType === 'toll_free' ? 'toll-free' : item.numberType ?? 'external'}</div>
            </div>
            <Badge tone={healthTone}>{lifecycle.replaceAll('_', ' ').toLowerCase()}</Badge>
            <Badge tone={['included','active'].includes(String(item.billingStatus)) ? 'good' : item.billingStatus === 'grace_period' ? 'warn' : 'neutral'}>billing {item.billingStatus ?? 'not configured'}</Badge>
            {active && item.dialNumber && <a href={`tel:${item.dialNumber}`} style={{ ...primary, padding: '7px 10px', textDecoration: 'none' }}><PhoneCall size={13}/>Call It Now</a>}
            <button aria-label={`Check provider health for ${label}`} style={{ ...quiet, padding: '7px 10px', ...disabledStyle(canAdmin && !busy) }} disabled={!canAdmin || !!busy} onClick={() => onHealth(item)}><HeartPulse size={13}/>Check health</button>
            {item.acquisitionMode === 'platform_provisioned' && lifecycle !== 'RELEASED' && <button aria-label={`Repair call routing for ${label}`} style={{ ...quiet, padding: '7px 10px', ...disabledStyle(canAdmin && !busy) }} disabled={!canAdmin || !!busy} onClick={() => onRepair(item)}><RefreshCw size={13}/>Repair routing</button>}
            {canRelease && <button aria-label={`Schedule disconnection for ${label}`} style={{ ...quiet, padding: '7px 10px', color: '#fda4af', ...disabledStyle(canAdmin && !busy) }} disabled={!canAdmin || !!busy} onClick={() => onStartRelease(item)}>Disconnect</button>}
          </div>
          <div style={{ display:'grid',gap:4,marginTop:9,overflowWrap:'anywhere' }}>
            <strong>Incoming route: {savedInboundRouteReady(item) ? 'Assigned; saved line checks ready' : 'Not ready for a verified live conversation'}</strong>
            <span style={{color:semantic.textMuted,fontSize:12}}>Receptionist: {item.assignedAgentName ?? profiles.find(profile=>profile.id===item.profileId)?.name ?? 'Unassigned'}{item.profileId && item.profileReady!==true ? ' (active assignment not verified)' : ''}</span>
            <span style={{color:semantic.textMuted,fontSize:12}}>Workflow: {item.workflowName ?? flows.find(candidate=>candidate.id===item.activeFlowId)?.name ?? 'Unassigned'}{item.activeFlowId && item.workflowReady!==true ? ' (published assignment not verified)' : ''}</span>
          </div>
          <div style={{ color: semantic.textMuted, fontSize: 12, marginTop: 4 }}>
            Phone-line status: {friendlyCallStatus(item.providerNumberStatus ?? 'unconfigured')} · Call routing: {friendlyCallStatus(item.healthStatus ?? 'unknown')} · Last checked: {item.healthCheckedAt ? new Date(item.healthCheckedAt).toLocaleString() : 'never'}
          </div>
          {/^[a-f0-9-]{36}$/i.test(String(item.id))&&<a style={{...quiet,minHeight:44,textDecoration:'none'}} href={hrefFor('/calls?line='+encodeURIComponent(String(item.id)))}>Open actual call history for this number</a>}
          <IncomingLineEvidence key={String(item.id)+':'+String(item.profileId)+':'+String(item.activeFlowId)} line={item} canAdmin={canAdmin} disabled={!!busy} hrefFor={hrefFor}/>
          {item.connectionPlan && <div style={{ color: '#fde68a', fontSize: 12, marginTop: 6 }}>Complete the carrier steps before this number can pass the connection check.</div>}
          {itemIssues.length > 0 && <div style={{ color: '#fda4af', fontSize: 12, marginTop: 6 }}>{itemIssues.length} issue{itemIssues.length === 1 ? '' : 's'} needing review: {itemIssues.map(issue => words(issue.issueType)).join(', ')}</div>}
          {lifecycle === 'RELEASE_PENDING' && releaseAt && <div style={{ marginTop: 11, padding: 11, border: '1px solid rgba(251,191,36,.4)', borderRadius: 9 }}>
            <strong style={{ color: '#fde68a' }}>Disconnection scheduled for {releaseAt.toLocaleString()}</strong>
            <p style={{ color: semantic.textMuted, fontSize: 12 }}>Twilio still controls this number. Billing changes after Twilio confirms it has been disconnected.</p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {!holdElapsed && <button style={quiet} disabled={!canAdmin || !!busy} onClick={() => onCancelRelease(item)}>Cancel disconnection</button>}
              {holdElapsed && <button style={{ ...primary, background: '#9f1239' }} disabled={!canAdmin || !!busy} onClick={() => onExecuteRelease(item)}>Disconnect number from Twilio</button>}
            </div>
          </div>}
          {releaseNumberId === String(item.id) && <div style={{ marginTop: 11, padding: 11, border: '1px solid rgba(251,113,133,.45)', borderRadius: 9 }}>
            <strong style={{ color: '#fda4af' }}>Schedule this Twilio number to be disconnected?</strong>
            <p style={{ color: semantic.textMuted, fontSize: 12 }}>Live use pauses immediately. A recovery period starts, during which the disconnection can be canceled. Type RELEASE NUMBER to authorize scheduling.</p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <input aria-label={`Type RELEASE NUMBER to schedule release for ${label}`} style={{ ...field, maxWidth: 240 }} value={releasePhrase} onChange={event => onReleasePhrase(event.target.value)}/>
              <button style={{ ...primary, background: '#9f1239', ...disabledStyle(releasePhrase === 'RELEASE NUMBER' && !busy) }} disabled={releasePhrase !== 'RELEASE NUMBER' || !!busy} onClick={() => onRelease(item)}>Schedule disconnection</button>
              <button style={quiet} disabled={!!busy} onClick={onCloseRelease}>Keep number</button>
            </div>
          </div>}
        </article>;
      }) : <div style={{ color: semantic.textMuted }}>No general-purpose phone number has been configured.</div>}
    </div>
  </section>;
}

function AgentEditor({agent,setAgent,canWrite,busy,editing,affectedLines,onReset,onSave}:{agent:Row;setAgent:(value:any)=>void;canWrite:boolean;busy:string;editing:boolean;affectedLines:string[];onReset:()=>void;onSave:()=>void}) {
  return <section style={panel}><Heading icon={<Bot/>} title={editing?"Edit saved receptionist":"2. Create your AI receptionist"} subtitle="Describe the business in normal language. CallCommand builds the controlled agent instructions; you do not need to write a system prompt."/>{editing?<p role="status">Editing the existing receptionist. {affectedLines.length?'Changes affect: '+affectedLines.join(', ')+'. Save only when calls are idle.':'No number currently uses this receptionist.'}</p>:<p>New receptionists are saved without changing the default for any phone number. Assign the intended incoming line in setup.</p>}<div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', gap: 10 }}><Field label="Receptionist name"><input style={field} value={agent.name} onChange={event => setAgent({ ...agent, name: event.target.value })}/></Field><Field label="Business or department"><input style={field} value={agent.businessName} placeholder="Acme Services" onChange={event => setAgent({ ...agent, businessName: event.target.value })}/></Field><Field label="Department"><input style={field} value={agent.department} onChange={event => setAgent({ ...agent, department: event.target.value })}/></Field><Field label="Voice"><select style={field} value={agent.voice} onChange={event => setAgent({ ...agent, voice: event.target.value })}><option value="alloy">Warm and balanced</option><option value="verse">Clear and conversational</option><option value="sage">Calm and professional</option></select></Field><Field label="Greeting"><textarea style={{ ...field, minHeight: 82 }} value={agent.greeting} onChange={event => setAgent({ ...agent, greeting: event.target.value })}/></Field><Field label="Personality and tone"><textarea style={{ ...field, minHeight: 82 }} value={agent.tone} onChange={event => setAgent({ ...agent, tone: event.target.value })}/></Field><Field label="What should this receptionist accomplish?"><textarea style={{ ...field, minHeight: 92 }} value={agent.purpose} onChange={event => setAgent({ ...agent, purpose: event.target.value })}/></Field><Field label="What should callers know about the business?"><textarea style={{ ...field, minHeight: 92 }} value={agent.businessDescription} onChange={event => setAgent({ ...agent, businessDescription: event.target.value })}/></Field><Field label="Business hours"><input style={field} value={agent.businessHours} onChange={event => setAgent({ ...agent, businessHours: event.target.value })}/></Field><Field label="Languages" hint="Separate multiple languages with commas."><input style={field} value={agent.languages} onChange={event => setAgent({ ...agent, languages: event.target.value })}/></Field><Field label="If the receptionist is unsure" hint={fallbackGuidance[agent.fallbackBehavior]}><select aria-label="If the receptionist is unsure" style={field} value={agent.fallbackBehavior} onChange={event=>setAgent({...agent,fallbackBehavior:event.target.value})}><option value="callback">Offer an internal follow-up</option><option value="transfer">Offer verified human help</option><option value="voicemail">Offer voicemail when permitted</option><option value="end_call">Politely end the call</option></select></Field></div><button data-testid="button-callcommand-create-profile" style={{ ...primary, marginTop: 13, ...disabledStyle(canWrite && !busy && Boolean(agent.name.trim() && agent.greeting.trim())) }} disabled={!canWrite || !!busy || !agent.name.trim() || !agent.greeting.trim()} onClick={onSave}><Bot size={15}/>{editing ? 'Save receptionist changes' : 'Create receptionist'}</button> <button type="button" style={quiet} disabled={!!busy} onClick={onReset}>{editing?'Cancel edit and start a new receptionist':'Reset new receptionist draft'}</button></section>;
}

function LineAlertSettings({product,flow,setFlow,alerts,setAlerts,alertReady,alertConfirmed,onAlertConfirm,endpoints,canAdmin,busy,onSaveAlerts}:{product:ProductWorkspace|null;flow:Row;setFlow:(value:any)=>void;alerts:Row;setAlerts:(value:any)=>void;alertReady:boolean;alertConfirmed:boolean;onAlertConfirm:(value:boolean)=>void;endpoints:Row[];canAdmin:boolean;busy:string;onSaveAlerts:()=>void}){
  const rule=product?.rules?.find(r=>r.managedKey==='commercial_channel_alerts:'+flow.channelId),savedEmail=rows(rule?.actionsJson).find(a=>a.actionType==='email');
  const provider=rows(product?.providers?.shared).find(p=>p.kind==='email');
  const status=!flow.channelId?'Select a saved phone number.':!savedEmail||savedEmail.enabled===false?'No automatic email is enabled for this line.':savedEmail.deliveryMode!=='redacted-terminal-v1'?'An older recipient is saved. Review and save the exact line to enable future redacted summaries.':'Automatic post-call email is enabled for future calls on this line.';
  const worker=product?.providers?.notificationWorker;
  const workerText=worker?.ready===true?'Notification worker heartbeat is ready.':worker?.reasonCode?'Notification worker not ready: '+String(worker.reasonCode)+'. Pending email will not be shown as sent.':'Current notification worker status is unavailable.';
  const providerText=provider?.state==='configured'?'Email provider '+String(provider.name??'Resend')+' is configured (not a delivery test).':provider?.state==='test'?'Test provider only; no external email will be sent.':provider?.state==='disabled'?'Email provider is disabled. Ask your OperatorOS administrator to configure Resend and the verified sender.':'Current email provider status is unavailable.';
  return <section id="callcommand-line-alerts" style={{...panel,marginBlock:space.md}} aria-label="Post-call email and alerts"><Heading icon={<AlertTriangle/>} title="Post-call email and alerts" subtitle="Choose the exact phone line, email recipient and other optional alerts. You do not need to create or republish a workflow."/>
    <Field label="Number for separate alert settings"><select style={field} value={flow.channelId} onChange={event => setFlow({ ...flow, channelId: event.target.value })}><option value="">Choose phone number</option>{product?.channels.filter(assignableLine).map(item => <option key={item.id} value={item.id}>{item.name ?? item.phoneMasked ?? 'Business number'}</option>)}</select></Field>
    <p><strong>{status}</strong></p><p style={{color:provider?.state==='configured'?semantic.textMuted:'#fde68a'}}>{providerText}</p><p style={{color:worker?.ready===true?semantic.textMuted:'#fde68a'}}>{workerText}</p>
    <div style={{ display: 'grid', gap: 9, marginTop: 13 }}><p style={{margin:0,color:semantic.textMuted}}>One automatic redacted summary is queued after a verified carrier call ends. Caller identity, contact details, transcript, recordings and security codes stay inside CallCommand. The signed-in call link opens the complete original record.</p><label style={{ color: semantic.textMuted, fontSize: 13 }}><input type="checkbox" disabled={!alertReady||!!busy||!canAdmin} checked={Boolean(alerts.emailEnabled)} onChange={event => setAlerts({ ...alerts, emailEnabled: event.target.checked })}/> Email a call summary</label>{alerts.emailEnabled && <Field label="Email recipient"><input style={field} type="email" disabled={!alertReady||!!busy||!canAdmin} value={alerts.email} onChange={event => setAlerts({ ...alerts, email: event.target.value })}/></Field>}<label style={{ color: semantic.textMuted, fontSize: 13 }}><input type="checkbox" disabled={!alertReady||!!busy||!canAdmin} checked={Boolean(alerts.slackEnabled)} onChange={event => setAlerts({ ...alerts, slackEnabled: event.target.checked })}/> Send a Slack alert</label>{alerts.slackEnabled && <Field label="Connected Slack destination"><select style={field} disabled={!alertReady||!!busy||!canAdmin} value={alerts.slackEndpointId} onChange={event => setAlerts({ ...alerts, slackEndpointId: event.target.value })}><option value="">Choose a connected destination</option>{endpoints.map(item => <option key={item.id} value={item.id}>{item.name ?? item.label ?? item.urlHost ?? 'Configured endpoint'}</option>)}</select></Field>}<label style={{ color: semantic.textMuted, fontSize: 13 }}><input type="checkbox" disabled={!alertReady||!!busy||!canAdmin} checked={Boolean(alerts.webhookEnabled)} onChange={event => setAlerts({ ...alerts, webhookEnabled: event.target.checked })}/> Send a signed webhook</label>{alerts.webhookEnabled && <Field label="Connected webhook destination"><select style={field} disabled={!alertReady||!!busy||!canAdmin} value={alerts.webhookEndpointId} onChange={event => setAlerts({ ...alerts, webhookEndpointId: event.target.value })}><option value="">Choose a configured endpoint</option>{endpoints.map(item => <option key={item.id} value={item.id}>{item.name ?? item.label ?? item.urlHost ?? 'Configured endpoint'}</option>)}</select></Field>}<label><input type="checkbox" disabled={!alertReady||!!busy||!canAdmin} checked={alertConfirmed&&alertReady} onChange={e=>onAlertConfirm(e.target.checked)}/> I reviewed this exact number and authorize future configured call-summary alerts. Saving does not send a message now.</label><div style={{ display: 'flex', gap: 9, flexWrap: 'wrap' }}><button style={{ ...quiet, ...disabledStyle(canAdmin && !busy && alertReady&&alertConfirmed) }} disabled={!canAdmin || !!busy || !alertReady||!alertConfirmed} onClick={onSaveAlerts}><AlertTriangle size={15}/>{busy === 'alerts' ? 'Saving alerts…' : 'Save alert settings'}</button></div></div>
    <small style={{color:semantic.textMuted}}>Saving never sends a retroactive or test email. Review actual provider acceptance and error status in the original call’s Follow-up actions.</small>
  </section>;
}
function WorkflowEditor({hrefFor, product, flow, setFlow, templateKey, setTemplateKey, canAdmin, busy, onActivate }: {hrefFor:(path:string)=>string; product: ProductWorkspace | null; flow: Row; setFlow: (value: any) => void; templateKey: keyof typeof TEMPLATES; setTemplateKey: (key: keyof typeof TEMPLATES) => void; canAdmin: boolean; busy: string; onActivate: () => void }) {
  return <section style={panel}><Heading icon={<Workflow/>} title="3. Choose what work follows a call" subtitle="Create a published internal workflow. Assign it to a number separately, then review the current ticket route and caller security."/>{!canAdmin && <p style={{ color: '#fde68a', fontSize: 13 }}>You can review this configuration, but an organization administrator must publish and assign it.</p>}<div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(205px,1fr))', gap: 9 }}>{Object.entries(TEMPLATES).map(([key, item]) => <button key={key} aria-pressed={templateKey === key} style={{ ...quiet, textAlign: 'left', alignItems: 'flex-start', background: templateKey === key ? 'rgba(16,185,129,.18)' : '#102630' }} onClick={() => setTemplateKey(key as keyof typeof TEMPLATES)}><span><strong>{item.label}</strong><small style={{ display: 'block', color: semantic.textMuted, marginTop: 5, lineHeight: 1.4 }}>{item.description}</small></span></button>)}</div><div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', gap: 10, marginTop: 13 }}><Field label="Workflow name"><input style={field} value={flow.name} onChange={event => setFlow({ ...flow, name: event.target.value })}/></Field><Field label="Editable workflow description"><textarea style={{ ...field, minHeight: 80 }} value={flow.description} onChange={event => setFlow({ ...flow, description: event.target.value })}/></Field></div><div style={{marginTop:13}}><button data-testid="button-callcommand-activate-workflow" style={{ ...primary, ...disabledStyle(canAdmin && !busy && Boolean(flow.name.trim())) }} disabled={!canAdmin || !!busy || !flow.name.trim()} onClick={onActivate}><GitBranch size={15}/>{busy === 'workflow' ? 'Saving published workflow…' : 'Create published workflow (unassigned)'}</button></div><TicketRoutingSettings lines={product?.channels??[]} flows={(product?.flows??[]).map(item=>({id:String(item.id),name:String(item.name??'Workflow'),status:String(item.status),activeVersion:Number(item.activeVersion)}))} canAdmin={canAdmin}/><CallCommandSecurityConfirmation canAdmin={canAdmin} hrefFor={hrefFor}/></section>;
}

function TransferAndTest({ transfer, setTransfer, product, verificationCode, setVerificationCode, canWrite, canAdmin,onRefresh,busy, onCreateTarget, onStartVerification, onCheckVerification }: { transfer: Row; setTransfer: (value: any) => void; product: ProductWorkspace | null; verificationCode: Row; setVerificationCode: (value: any) => void; canWrite: boolean; canAdmin:boolean;onRefresh:()=>Promise<unknown>;busy: string; onCreateTarget: () => void; onStartVerification: (item: Row) => void; onCheckVerification: (item: Row) => void }) {
  const [now,setNow]=useState(()=>Date.now());
  useEffect(()=>{
    const deadlines=(product?.targets??[]).map(item=>transferVerificationView(item,Date.now()).expiresAt)
      .filter((deadline):deadline is number=>deadline!==null);
    if(!deadlines.length)return;
    const timer=setTimeout(()=>setNow(Date.now()),Math.max(0,Math.min(...deadlines)-Date.now())+10);
    return ()=>clearTimeout(timer);
  },[product?.targets,now]);
  return <section style={panel}><Heading icon={<Users/>} title="4. Configure human help and alerts" subtitle="A saved transfer destination remains pending until the destination proves it can receive the verification challenge."/><div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', gap: 10 }}><Field label="Person or team"><input style={field} value={transfer.label} onChange={event => setTransfer({ ...transfer, label: event.target.value })}/></Field><Field label="Phone number"><input style={field} value={transfer.phone} placeholder="+1 555 123 4567" onChange={event => setTransfer({ ...transfer, phone: event.target.value })}/></Field><button style={{ ...primary, alignSelf: 'end', ...disabledStyle(canWrite && !busy && /^\+[1-9]\d{7,14}$/.test(transfer.phone)) }} disabled={!canWrite || !!busy || !/^\+[1-9]\d{7,14}$/.test(transfer.phone)} onClick={onCreateTarget}><Plus size={15}/>Save pending destination</button></div><div style={{ display: 'grid', gap: 8, marginTop: 13 }}>{product?.targets.map(item => { const view = transferVerificationView(item,Math.max(now,Date.now())); return <div key={item.id} data-testid={`transfer-destination-${item.id}`} style={{ padding: 11, border: '1px solid rgba(94,234,212,.14)', borderRadius: 9, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}><div style={{ flex: 1, minWidth: 180 }}><strong>{item.label}</strong><div style={{ color: semantic.textMuted, fontSize: 12 }}>{item.phoneMasked ?? 'Destination'}</div><p aria-live="polite" style={{ marginBlock:6,color:semantic.textMuted,fontSize:12 }}>{view.detail}</p></div><Badge tone={view.good ? 'good' : 'warn'}>{view.label}</Badge>{view.send&&<button style={{ ...quiet, padding: '7px 10px' }} disabled={!canWrite || !!busy} onClick={() => onStartVerification(item)}>{view.label==='Not verified'?'Send code':'Request new code'}</button>}{view.check&&<><input aria-label={`Verification code for ${item.label}`} style={{ ...field, width: 120 }} inputMode="numeric" autoComplete="one-time-code" disabled={!canWrite||!!busy} value={verificationCode[item.id] ?? ''} onChange={event => setVerificationCode({ ...verificationCode, [item.id]: event.target.value.replace(/\D/g, '').slice(0, 10) })}/><button style={{ ...primary, padding: '7px 10px' }} disabled={!canWrite || !!busy || !validTransferCode(verificationCode[item.id] ?? '')} onClick={() => onCheckVerification(item)}>Verify</button></>}{canAdmin&&item.kind==='external'&&item.status!=='archived'&&<><TransferTargetAvailability key={'hours:'+String(item.id)} target={{id:String(item.id),label:String(item.label)}} disabled={!!busy} onRefresh={onRefresh}/><TransferTargetRetirement key={'retire:'+String(item.id)} target={item} disabled={!!busy} onRefresh={onRefresh}/></>}</div>; })}</div><p style={{color:semantic.textMuted}}>After the number, routing and receptionist checks pass, make a short real call to your business number and review Calls and history.</p></section>;
}

type RetirementView={directForwardReferences?:{id:string;name:string;used:boolean}[];targetId:string;label:string;status:string;verified:boolean;updatedAt:string;affectedLines:{id:string;name:string;version:number}[];reasons:string[];eligible:boolean;digest:string};
function TransferTargetRetirement({target,disabled,onRefresh}:{target:Row;disabled:boolean;onRefresh:()=>Promise<unknown>}){
 const tenant=getActiveTenantId()??'',ref=useRef<AbortController|null>(null),[view,setView]=useState<RetirementView|null>(null),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 useEffect(()=>()=>ref.current?.abort(),[]);
 async function act(save=false){if(ref.current||disabled||getActiveTenantId()!==tenant||save&&(!view?.eligible||!confirmed))return;
  const c=new AbortController();ref.current=c;setBusy(true);setNote('');
  try{const r=await fetch('/api/modules/callcommand-ai/product/ticket-routing/transfer-targets/'+encodeURIComponent(String(target.id))+'/retirement',{method:save?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenant,...(save?{'Content-Type':'application/json'}:{})},...(save?{body:JSON.stringify({digest:view!.digest,confirmed:true})}:{})});
   const data=await r.json();if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store'))throw Error(data.error??'Saved destination review unavailable.');
   if(data.targetId!==target.id||typeof data.label!=='string'||typeof data.eligible!=='boolean'||!/^[a-f0-9]{64}$/.test(data.digest)||!Array.isArray(data.reasons)||!Array.isArray(data.affectedLines)||save&&data.status!=='archived')throw Error('Exact destination outcome unconfirmed.');
   setView(data);setConfirmed(false);if(save){setNote('Destination retired from future general transfer selection. Original verification and history retained.');await onRefresh();}
  }catch(e){if(!c.signal.aborted){setView(null);setConfirmed(false);setNote(e instanceof Error?e.message:'Retirement unconfirmed. Reload saved destinations.');}}
  finally{if(ref.current===c)ref.current=null;if(!c.signal.aborted)setBusy(false);}
 }
 return <details style={{flexBasis:'100%',minWidth:0}}><summary>Retire obsolete human destination</summary><p>Review all current organization phone routes first. The saved destination and historical transfers stay in the record; no provider request.</p>
 <button type="button" style={quiet} disabled={busy||disabled} onClick={()=>void act()}>Review retirement of {String(target.label)}</button>
 {view&&<section aria-label="Review exact human destination retirement"><strong>{view.label} - {view.status}</strong><p>{view.verified?'Previously verified':'Not verified'}</p><ul>{view.affectedLines.map(l=><li key={l.id}>{l.name}</li>)}</ul>{view.reasons.map(reason=><p key={reason} role="status">{reason}</p>)}
 {view.directForwardReferences?.length?<div><strong>Exact saved direct forwarding references</strong><ul>{view.directForwardReferences.map(l=><li key={l.id}>{l.name}: {l.used?'used by its current answering policy':'unused legacy binding; clear it in that number’s answering policy before retiring this destination'}</li>)}</ul></div>:null}
 {view.eligible&&<><label><input type="checkbox" disabled={busy||disabled} checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed these current phone lines and no longer need this destination for future transfers.</label><button type="button" style={quiet} disabled={busy||disabled||!confirmed} onClick={()=>void act(true)}>Retire reviewed human destination</button></>}</section>}
 {note&&<p role="status">{note}</p>}</details>;
}
function ReadinessPanel({readiness,goLiveReady,lines,selectedLineId,onSelectLine,confirmed,onConfirm,canAdmin,busy,onGoLive}:{lines:Row[];selectedLineId:string;onSelectLine:(id:string)=>void;confirmed:boolean;onConfirm:(value:boolean)=>void; readiness: Array<{ label: string; ready: boolean; detail: string }>; goLiveReady: boolean; canAdmin: boolean; busy: string; onGoLive: () => void }) {
  return <section style={panel}><Heading icon={<ShieldCheck/>} title="6. Go-live readiness" subtitle="Go Live remains locked until this organization's Twilio connection, incoming route, receptionist workflow, and OpenAI Realtime SIP setup pass their checks."/><Field label="Number to enable"><select style={field} value={selectedLineId} disabled={!canAdmin||!!busy} onChange={e=>onSelectLine(e.target.value)}><option value="">Choose the exact number</option>{lines.map(line=><option key={line.id} value={line.id}>{lineLabel(line)}</option>)}</select></Field>{!selectedLineId&&<p>Select the actual incoming number first; displayed checks are not authorization to enable it.</p>}<div style={{ display: 'grid', gap: 8 }}>{readiness.map(item => <div key={item.label} style={{ display: 'flex', gap: 9, padding: 10, border: '1px solid rgba(94,234,212,.13)', borderRadius: 9 }}><span style={{ color: item.ready ? '#34d399' : '#fbbf24' }}>{item.ready ? <CheckCircle2 size={16}/> : <Clock3 size={16}/>}</span><div><strong>{item.label}</strong><div style={{ color: semantic.textMuted, fontSize: 12, marginTop: 3 }}>{item.detail}</div></div></div>)}</div><label><input type="checkbox" checked={confirmed&&goLiveReady} disabled={!goLiveReady||!canAdmin||!!busy} onChange={e=>onConfirm(e.target.checked)}/> I reviewed this exact selected number and want to enable its saved live routing. Existing organization overflow and lease settings stay unchanged.</label><button style={{ ...primary, marginTop: 13, ...disabledStyle(goLiveReady && confirmed&&canAdmin && !busy) }} disabled={!goLiveReady || !confirmed||!canAdmin || !!busy} onClick={onGoLive}><Radio size={15}/>{goLiveReady ? 'Enable Realtime and Go Live' : 'Go Live locked — complete required checks'}</button></section>;
}

function CallsWorkspace({ historyVerified, hasLiveCalls, recordId, onRefresh, calls, query, setQuery, selectedCallId, setSelectedCallId, reviewHere, detail, detailLoading, canWrite, canAdmin, busy, numbers, hrefFor }: { historyVerified:boolean;hasLiveCalls:boolean;recordId?:string;onRefresh:()=>void; calls: Row[]; query: string; setQuery: (value: string) => void; selectedCallId: string; setSelectedCallId: (value: string) => void; reviewHere:(value:string)=>void; detail: Row | null; detailLoading: boolean; canWrite: boolean; canAdmin:boolean; busy: string; numbers:Row[]; hrefFor:(path:string)=>string }) {
  const call = detail?.call?.id===selectedCallId?detail.call as Row:undefined;
  const focusReview=useRef<HTMLElement|null>(null),inPlace=useRef(false);
  useEffect(()=>{if(inPlace.current&&call?.id===selectedCallId){inPlace.current=false;focusReview.current?.focus();}},[call?.id,selectedCallId]);
  const realCall = isLiveProviderCall(call);
  const assignedLine=call?.channelId ? numbers.find(number=>number.id===call.channelId) : undefined;
  const reference=safeRealtimeFailureReference(call?.realtimeErrorCode);
  const lineMask=safeHistoryLineMask(assignedLine?.phoneMasked);
  const callId = String(call?.id ?? '');
  const completed = String(call?.status ?? '').toLowerCase() === 'completed';
  const analyzed = Boolean(call?.analyzedAt);
  const handoffReady = Boolean(callId && completed && analyzed && canWrite && realCall);
  const handoffDisabledReason = !realCall
    ? 'Complete and analyze a verified live call to use these connected workflows.'
    : !canWrite
      ? 'You need edit access to create follow-up records from this call.'
      : !completed
        ? 'This call must be completed before it can become follow-up work.'
        : !analyzed
          ? 'Analyze this call first so the new record has a verified summary, intent, and priority.'
          : undefined;
  const sourceVersion = call?.version ?? call?.updatedAt ?? call?.analyzedAt;
  const sourceDeepLink = `/modules/callcommand-ai/calls/${callId}`;
  const confirmationText = 'I confirm that this should create internal records only. It will not call, text, email, or send any other message to the caller.';
  const [routeChoice,setRouteChoice]=useState<{callId:string;destination:TicketDestination|'lead'|'all'}>({callId:'',destination:'all'});
  const choice=routeChoice.callId===callId?routeChoice.destination:'all';
  const choose=useCallback((destination:TicketDestination|'lead'|'all')=>setRouteChoice({callId,destination}),[callId]);

  return (
    <div id="callcommand-calls" style={{ display: 'grid', gap: space.lg }}>
      <section style={panel}>
        <Heading icon={<PhoneCall/>} title="Call history" subtitle="Review recent inbound and outbound calls, or search full saved live history using the filters below."/>
        <button type="button" style={{...quiet,minHeight:44}} disabled={!!busy} onClick={onRefresh}><RefreshCw size={15}/>Refresh call history</button>
        {historyVerified&&<CallCommandHistorySearch key={getActiveTenantId()??'history'} canAdmin={canAdmin} numbers={numbers} onChoose={setSelectedCallId} onReviewHere={id=>{inPlace.current=true;reviewHere(id);}}/>}
        <Field label="Search calls">
          <input style={field} type="search" value={query} placeholder="Caller, status, or summary" onChange={event => setQuery(event.target.value)}/>
        </Field>
        <p style={{color:semantic.textMuted,margin:'8px 0 0'}}>Recent snapshot across all authorized lines. For the exact number or date range, use full recorded history above.</p>
        <div style={{ display: 'grid', gap: 8, marginTop: 12 }}>
          {calls.length ? calls.map(item => (
            <button key={item.id} data-call-id={item.id} aria-pressed={selectedCallId === item.id} style={{ ...quiet, textAlign: 'left',flexWrap:'wrap',alignItems:'flex-start',background: selectedCallId === item.id ? 'rgba(16,185,129,.16)' : '#102630' }} onClick={() => setSelectedCallId(item.id)}>
              <span style={{ flex:'1 1 180px',minWidth:0,overflowWrap:'anywhere' }}>
                <strong>{item.subjectName ?? item.phoneMasked ?? 'Caller'}</strong>
                <small style={{ display: 'block', color: semantic.textMuted, marginTop: 4 }}>{item.direction} · Live provider call record{typeof item.historicalLineName==='string'?(' · '+item.historicalLineName):''}{typeof item.createdAt==='string'&&Number.isFinite(Date.parse(item.createdAt))?(' · '+new Date(item.createdAt).toLocaleString()):''}</small>
                <small style={{ display: 'block', color: semantic.textMuted, marginTop: 4 }}>{carrierHistoryOutcome(item)}{transferHistoryOutcome(item)?' - '+transferHistoryOutcome(item):''}{item.summary ? ` · ${item.summary}` : ''}</small>
              </span>
              <Badge tone={item.realtimeStatus==='failed'?'warn':item.realtimeStatus==='completed'&&aiHistoryConnected(item)?'good':'neutral'}>{aiHistoryOutcome(item)}</Badge>
            </button>
          )) : <span style={{ color: semantic.textMuted }}>{!historyVerified?'Call history could not be verified. Refresh to check again.':hasLiveCalls?'No live calls match this search.':'No live calls recorded yet. Once setup checks pass, make a short call to your business number.'}</span>}
        </div>
      </section>

      {detailLoading && <section style={panel} role="status"><Loader2 size={16} style={{ verticalAlign: -3, marginRight: 8 }}/>Loading the selected call…</section>}

      {selectedCallId&&!detailLoading&&!call&&historyVerified&&<div role="status"><p>This live call record is not available. No different call has been selected.</p><button type="button" style={{...quiet,minHeight:44}} disabled={!!busy} onClick={onRefresh}>Retry selected call</button></div>}
      {detail && call && realCall && (
        <section style={panel} tabIndex={-1} ref={focusReview} aria-label="Selected recorded call review">
          {!recordId&&<a href={hrefFor('/calls/'+encodeURIComponent(callId))} style={{...quiet,minHeight:44,textDecoration:'none'}}>Open selected call as a standalone record</a>}
          <Heading
            icon={<FileText/>}
            title={call.subjectName ?? call.phoneMasked ?? 'Call detail'}
            subtitle="Review what the caller needed, what happened during the conversation, and the follow-up work your team can start now."
            action={<Badge tone="neutral">Live provider call record</Badge>}
          />
          <p style={{ color: semantic.textMuted }}>{call.summary ?? 'No summary is available.'}</p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 8, marginBottom: 14 }}>
            {[['Phone carrier', carrierHistoryOutcome(call)],['AI conversation', aiHistoryOutcome(call)], ['Priority', words(call.priority)], ['Caller tone', words(call.sentiment)], ['Analysis method', friendlyAnalysisMethod(call)]].map(([label, value]) => (
              <div key={label} style={{ padding: 10, background: '#07151c', borderRadius: 8 }}>
                <small style={{ color: semantic.textMuted }}>{label}</small>
                <div style={{ fontWeight: 800, marginTop: 3 }}>{value ?? 'Not available'}</div>
              </div>
            ))}
          </div>
          {call.historicalLineRetired===true&&<p>Historical call on retired line: {String(call.historicalLineName??'Business number')}. The original line no longer appears in current setup.</p>}
          {canAdmin&&historyVerified&&call.direction==='inbound'&&assignedLine&&call.historicalLineRetired!==true&&/^[a-f0-9-]{36}$/i.test(String(assignedLine.id))&&/^[a-f0-9-]{36}$/i.test(callId)&&<a href={hrefFor('/setup?line='+encodeURIComponent(String(assignedLine.id))+'&stage=evidence&call='+encodeURIComponent(callId))} style={{...quiet,minHeight:44,textDecoration:'none'}}>Compare this exact inbound call with current line setup</a>}
          {transferHistoryOutcome(call)&&<p role="status"><strong>Human transfer:</strong> {transferHistoryOutcome(call)}. Review the exact recorded call for available follow-up work.</p>}
          {call.realtimeStatus==='failed' && <div role="status" style={{color:'#fde68a',overflowWrap:'anywhere',padding:12,border:'1px solid rgba(251,191,36,.35)',borderRadius:9,marginBottom:14}}>
            <strong>{aiHistoryConnected(call)?'The AI connection was confirmed before the failure.':'No AI conversation was confirmed for this call.'}</strong>
            {!hasRecordedCarrierTerminal(call)&&<p>A final carrier status has not been recorded. This does not establish that the call is still connected or that it completed.</p>}
            <p>{reference?`Support reference: ${reference}`:'Specific failure reference unavailable.'}</p>
            <p>Assigned phone line: {assignedLine ? `${assignedLine.name ?? assignedLine.friendlyName ?? 'Business number'}${lineMask?` (${lineMask})`:''}` : 'Linked line not available in the current workspace'}. Review the saved line and connection health before another test call.</p>
            <div style={{display:'flex',flexWrap:'wrap',gap:8}}>
              <a href={hrefFor('/numbers')} style={{...quiet,minHeight:44,textDecoration:'none'}}>Review phone numbers</a>
              <a href={hrefFor('/health')} style={{...quiet,minHeight:44,textDecoration:'none'}}>Review connection health</a>
            </div>
          </div>}
          {call.direction==='inbound'&&canWrite&&<CallCommandFailureFollowup key={callId} callId={callId}
            disabled={!!busy||!historyVerified} canAdmin={canAdmin} hrefFor={hrefFor} onRecorded={onRefresh}/>}
          {call.direction==='inbound'&&canWrite&&<CallCommandCallerRequests key={'caller-request:'+callId} callId={callId} canAdmin={canAdmin} disabled={!!busy||!historyVerified} onRecorded={onRefresh}/>}
          <h3>Transcript</h3>
          <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', padding: 12, background: '#061117', border: '1px solid rgba(94,234,212,.14)', borderRadius: 9, color: '#d8f3ef', fontFamily: 'inherit', lineHeight: 1.55 }}>{call.transcript ?? 'No transcript was retained for this call.'}</pre>
          <Timeline title="Call timeline" items={rows(detail.events)} label={friendlyEventLabel} detail={friendlyEventDetail}/>
          <Timeline title="Workflow path" items={rows(detail.traces)} label={friendlyWorkflowStep} detail={item => words(item.outcome) || 'Workflow step recorded.'}/>
          <Timeline title="Follow-up actions" items={rows(detail.actions)} label={friendlyActionLabel} detail={friendlyActionDetail}/>
          {historyVerified&&<p style={{color:semantic.textMuted}}>{!rows(detail.actions).some(action=>action.actionType==='email')&&'No email delivery record exists for this call. '}<a href={hrefFor('/setup')+'?'+new URLSearchParams({line:String(call.channelId??''),stage:'email'})+'#callcommand-line-alerts'}>Configure future post-call email alerts for this line</a>. Existing calls are not resent when settings change.</p>}

          <div style={{ borderTop: '1px solid rgba(94,234,212,.14)', marginTop: 18, paddingTop: 18 }}>
            <Heading icon={<ArrowRight/>} title="Put this call to work" subtitle="Choose the ticket destination. Every native or external action requires explicit review before anything is created or sent."/>
            {canWrite&&call.direction==='inbound'&&hasRecordedCarrierTerminal(call)&&call.providerOutcome==='completed'&&(!analyzed||rows(detail.actions).some(action=>action.safeResult?.operatorReviewedNativeIntake===true))&&<CallCommandManualNativeIntake key={'operator-intake:'+callId} callId={callId} disabled={!!busy||!historyVerified} onRecorded={onRefresh}/>}
            <TicketRouteChoice key={callId} callId={callId} canWrite={handoffReady} canAdmin={canAdmin} summary={String(call.summary??'')} onChoice={choose}/>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,310px),1fr))', gap: 12 }}>
              {(choice==='all'||choice==='lead')&&<OutcomeWorkflowAction
                workflowKey="callcommand.analysis_to_tradeflowkit"
                aggregateId={callId}
                sourceDeepLink={sourceDeepLink}
                sourceModuleSlug="callcommand-ai"
                sourceType="callcommand_call"
                sourceKind="case"
                sourceVersion={sourceVersion}
                idempotencyScope="call-to-lead"
                payload={{ destinationType: 'tradeflowkit_lead' }}
                title="Create a sales lead"
                description="Send the caller's needs into TradeFlowKit so the sales team can qualify and follow up without retyping the call."
                destinationLabel="TradeFlowKit"
                confirmationText={confirmationText}
                previewItems={[
                  { label: 'TradeFlowKit lead', detail: 'Caller name, masked phone, call intent, analyzed summary, and mapped urgency.' },
                ]}
                actionLabel="Review lead creation"
                disabled={!handoffReady}
                disabledReason={handoffDisabledReason}
                testId="callcommand-create-tradeflowkit-lead"
              />}
              {(choice==='all'||choice==='tradeflowkit')&&<OutcomeWorkflowAction
                workflowKey="callcommand.analysis_to_tradeflowkit"
                aggregateId={callId}
                sourceDeepLink={sourceDeepLink}
                sourceModuleSlug="callcommand-ai"
                sourceType="callcommand_call"
                sourceKind="case"
                sourceVersion={sourceVersion}
                idempotencyScope="call-to-job"
                payload={{ destinationType: 'tradeflowkit_job' }}
                title="Create a service job"
                description="Turn the caller's service request into customer and job records ready for estimating, scheduling, and delivery."
                destinationLabel="TradeFlowKit"
                confirmationText={confirmationText}
                previewItems={[
                  { label: 'TradeFlowKit customer', detail: 'Caller name and masked phone linked back to this call.' },
                  { label: 'TradeFlowKit job', detail: 'Call intent, analyzed summary, lead status, and mapped priority.' },
                ]}
                actionLabel="Review job creation"
                disabled={!handoffReady}
                disabledReason={handoffDisabledReason}
                testId="callcommand-create-tradeflowkit-job"
              />}
              {(choice==='all'||choice==='pulsedesk')&&<OutcomeWorkflowAction
                workflowKey="callcommand.analysis_to_pulsedesk"
                aggregateId={callId}
                sourceDeepLink={sourceDeepLink}
                sourceModuleSlug="callcommand-ai"
                sourceType="callcommand_call"
                sourceKind="case"
                sourceVersion={sourceVersion}
                idempotencyScope="call-to-pulsedesk"
                payload={{ destinationType: 'pulsedesk_ticket', operationsOnlyApproved: true }}
                title="Create an operations request"
                description="Open a PulseDesk request from the analyzed call, or recover the original linked request after re-analysis. Existing technician edits remain unchanged."
                destinationLabel="PulseDesk"
                confirmationText="I reviewed this call summary and confirm it is limited to facility, equipment, supply, vendor, or department operations and contains no patient or clinical data. This creates an internal request only and does not message the caller."
                previewItems={[
                  { label: 'PulseDesk request', detail: 'Call intent, analyzed summary, mapped priority, and CallCommand intake label.' },
                ]}
                actionLabel="Review request creation"
                disabled={!handoffReady}
                disabledReason={handoffDisabledReason}
                testId="callcommand-create-pulsedesk-request"
              />}
              {(choice==='all'||choice==='techdeck')&&<OutcomeWorkflowAction
                workflowKey="callcommand.analysis_to_techdeck"
                aggregateId={callId}
                sourceDeepLink={sourceDeepLink}
                sourceModuleSlug="callcommand-ai"
                sourceType="callcommand_call"
                sourceKind="case"
                sourceVersion={sourceVersion}
                idempotencyScope="call-to-techdeck"
                payload={{ destinationType: 'techdeck_ticket' }}
                title="Create a technical support ticket"
                description="Open a TechDeck ticket with the analyzed issue and priority, or recover the original linked ticket after re-analysis without duplicating it or changing technician edits."
                destinationLabel="TechDeck"
                confirmationText={confirmationText}
                previewItems={[
                  { label: 'TechDeck ticket', detail: 'Call intent, analyzed issue summary, open status, and mapped technical priority.' },
                ]}
                actionLabel="Review ticket creation"
                disabled={!handoffReady}
                disabledReason={handoffDisabledReason}
                testId="callcommand-create-techdeck-ticket"
              />}
            </div>
          </div>
        </section>
      )}


    </div>
  );
}

function words(value: unknown): string {
  return String(value ?? '').replaceAll('_', ' ').replaceAll('-', ' ').trim();
}

function friendlyCallStatus(value: unknown): string {
  const status = String(value ?? '').toLowerCase();
  if (['completed', 'delivered', 'success', 'succeeded'].includes(status)) return 'Completed';
  if (['active', 'healthy', 'configured'].includes(status)) return 'Ready';
  if (['failed', 'error', 'degraded', 'unhealthy'].includes(status)) return 'Needs attention';
  if (['queued', 'pending', 'processing', 'running'].includes(status)) return 'In progress';
  if (['canceled', 'cancelled', 'suppressed'].includes(status)) return 'Stopped';
  return words(value) || 'Not available';
}

function friendlyAnalysisMethod(call: Row): string {
  const method = String(call.analysisProvider ?? call.analysisProvenance?.mode ?? '').toLowerCase();
  if (!method) return 'Not analyzed';
  return ['builtin', 'built_in', 'deterministic', 'rules'].some(value => method.includes(value)) ? 'Built-in review' : 'AI-assisted';
}

function friendlyEventLabel(item: Row): string {
  const value = String(item.eventType ?? item.type ?? '').toLowerCase();
  const mapped: Record<string, string> = {
    call_started: 'Call started', call_completed: 'Call completed', call_ended: 'Call ended',
    transcript_saved: 'Conversation saved', analysis_completed: 'Call reviewed',
    transfer_requested: 'Human help requested', transfer_completed: 'Transferred to human help',
    action_created: 'Follow-up work created', consent_recorded: 'Recording choice saved',
    'provider.twilio.sip_leg':'AI phone connection update', 'provider.twilio.sip_result':'AI phone connection ended',
    'provider.openai_realtime.incoming_rejected':'AI connection rejected',
  };
  return mapped[value] ?? (words(value) || 'Call activity recorded').replace(/^./, character => character.toUpperCase());
}

function friendlyEventDetail(item: Row): string {
  if (typeof item.summary === 'string' && item.summary.trim()) return item.summary;
  const payload = item.safePayload && typeof item.safePayload === 'object' ? item.safePayload as Row : {};
  if (['provider.twilio.sip_leg','provider.twilio.sip_result'].includes(String(item.eventType))) {
    const outcome=['queued','initiated','ringing','in-progress','answered','completed','failed','busy','no-answer','canceled'].includes(String(payload.outcome))?words(payload.outcome):'unavailable';
    const sip=typeof payload.sipResponseCode==='string'&&/^[1-6][0-9]{2}$/.test(payload.sipResponseCode)?payload.sipResponseCode:null;
    const carrier=typeof payload.carrierErrorCode==='string'&&/^[0-9]{3,6}$/.test(payload.carrierErrorCode)?payload.carrierErrorCode:null;
    return `Phone connection: ${outcome}${sip ? ` (SIP ${sip})` : ''}${carrier ? ` (carrier ${carrier})` : ''}. AI conversation ${payload.aiConnectionConfirmed===true?'connection confirmed':'not confirmed'}.`;
  }
  if (item.eventType==='provider.openai_realtime.incoming_rejected') {
    const status=typeof payload.providerStatus==='number'&&Number.isInteger(payload.providerStatus)&&payload.providerStatus>=400&&payload.providerStatus<=599?payload.providerStatus:null;
    return `AI request rejected: ${safeRealtimeFailureReference(payload.code) ?? 'reference unavailable'}${status ? ` (provider HTTP ${status})` : ''}`;
  }
  for (const key of ['summary', 'message', 'outcome', 'purpose', 'reason']) {
    if (typeof payload[key] === 'string' && payload[key].trim()) return payload[key];
  }
  return 'This activity was saved with the call.';
}

function friendlyWorkflowStep(item: Row): string {
  const step = item.sequence ? `Step ${item.sequence} · ` : '';
  const type = String(item.nodeType ?? '').toLowerCase();
  const label = type === 'condition' ? 'Decision checked' : type === 'action' ? 'Follow-up action' : type === 'end' ? 'Workflow completed' : type === 'start' ? 'Workflow started' : 'Workflow step';
  return `${step}${label}`;
}

function friendlyActionDetail(item:Row):string{
  if(item.actionType!=='email')return friendlyCallStatus(item.status);
  const delivery=item.emailDelivery;
  if(!delivery||typeof delivery!=='object')return 'Email delivery unconfirmed. Refresh this original call for retained provider evidence.';
  const code=typeof delivery.errorCode==='string'&&/^[A-Z0-9_]{1,80}$/.test(delivery.errorCode)?' · '+delivery.errorCode:'';
  const labels:Record<string,string>={
    provider_accepted:'Sent: email provider accepted the message. Mailbox arrival is not confirmed.',
    pending:'Pending: waiting for the notification worker. No send confirmed.',
    processing:'Processing: provider acceptance not yet confirmed.',
    retrying:'Retry scheduled using the same delivery identity; no send confirmed.',
    test_recorded:'Test recorded only; no external email was sent.',
    disabled:'Email provider disabled; no send confirmed.',
    cancelled:'Email stopped by destination or configuration controls; no send confirmed.',
    failed:'Email failed or requires review; no send confirmed.',
    unconfirmed:'Provider receipt unavailable; do not assume sent or retry blindly.',
  };
  const attempts=Number.isSafeInteger(delivery.attempts)&&delivery.attempts>0?' · Attempts '+delivery.attempts:'';
  const accepted=delivery.state==='provider_accepted'&&delivery.providerAcceptedAt?' · '+new Date(delivery.providerAcceptedAt).toLocaleString():'';
  const provider=typeof delivery.provider==='string'&&/^[a-z0-9_-]{1,80}$/i.test(delivery.provider)?' · '+delivery.provider:'';
  return (labels[String(delivery.state)]??labels.unconfirmed)+provider+code+attempts+accepted;
}

function friendlyActionLabel(item: Row): string {
  const type = String(item.actionType ?? '').toLowerCase();
  const mapped: Record<string, string> = { ticket: 'Support ticket', lead: 'Sales lead', task: 'Follow-up task', email: 'Email alert', slack: 'Slack alert', webhook: 'Connected-service alert', transfer: 'Human transfer' };
  return mapped[type] ?? (words(type) || 'Follow-up action').replace(/^./, character => character.toUpperCase());
}

function FollowUpWorkspace({ product, canWrite, busy, hrefFor,onAdvance }: { product: ProductWorkspace | null; canWrite: boolean; busy: string; hrefFor:(path:string)=>string; onAdvance: (type: 'tickets' | 'leads' | 'tasks', item: Row) => void }) {
  const groups: Array<{ type: 'tickets' | 'leads' | 'tasks'; title: string; items: Row[] }> = [
    { type: 'tickets', title: 'Tickets', items: product?.tickets ?? [] },
    { type: 'leads', title: 'Leads', items: product?.leads ?? [] },
    { type: 'tasks', title: 'Tasks', items: product?.tasks ?? [] },
  ];
  return <section id="callcommand-work" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,290px),1fr))', gap: space.md }}>
    {groups.map(group => <section key={group.type} style={panel}>
      <Heading icon={group.type === 'tickets' ? <FileText/> : group.type === 'leads' ? <Users/> : <CheckCircle2/>} title={group.title} subtitle="Saved follow-up work created from this organization's calls and workflows."/>
      {group.items.length ? <div style={{ display: 'grid', gap: 8 }}>{group.items.slice(0, 20).map(item => {
        const terminal = ['completed', 'won', 'lost', 'canceled'].includes(String(item.status));
        const investigation=group.type==='tasks'&&['Review unsuccessful inbound call','Caller requested human follow-up'].includes(String(item.title))&&!!item.callId&&!!item.actionRunId;
        return <article key={item.id} style={{ padding: 10, border: '1px solid rgba(94,234,212,.14)', borderRadius: 9 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', justifyContent: 'space-between' }}><strong>{item.title ?? item.name ?? item.company ?? 'Call follow-up'}</strong><Badge tone={terminal ? 'good' : 'neutral'}>{item.status}</Badge></div>
          {investigation&&<><p style={{color:semantic.textMuted}}>{item.description}</p>{item.callId&&<a href={hrefFor('/calls/'+encodeURIComponent(String(item.callId)))}>Open original recorded call</a>}</>}
          {!terminal && !investigation && <button style={{ ...quiet, marginTop: 8, ...disabledStyle(canWrite && !busy) }} disabled={!canWrite || !!busy} onClick={() => onAdvance(group.type, item)}>Advance</button>}
        </article>;
      })}</div> : <span style={{ color: semantic.textMuted }}>No {group.title.toLowerCase()} have been generated.</span>}
    </section>)}
  </section>;
}

function Timeline({ title, items, label, detail }: { title: string; items: Row[]; label: (item: Row) => string; detail: (item: Row) => string }) {
  return <div style={{ marginTop: 16 }}><h3>{title}</h3>{items.length ? <div style={{ display: 'grid', gap: 7 }}>{items.map((item, index) => <div key={item.id ?? index} style={{ display: 'flex', gap: 9, padding: 9, borderLeft: '2px solid #14b8a6', background: '#07151c' }}><span style={{ color: semantic.textMuted, fontSize: 11, minWidth: 90 }}>{item.createdAt ? new Date(item.createdAt).toLocaleString() : `Step ${index + 1}`}</span><div><strong>{label(item)}</strong>{detail(item) && <div style={{ color: semantic.textMuted, fontSize: 12, marginTop: 2 }}>{detail(item)}</div>}</div></div>)}</div> : <span style={{ color: semantic.textMuted }}>No records were captured for this section.</span>}</div>;
}

type BusyPolicyReview={policy:'refuse'|'forward'|'queue'|'voicemail';targetId:string|null;runtimeVersion:number;affectedLines:{id:string;name:string;version:number}[];verifiedTargets:{id:string;label:string}[];eligible:boolean;reasons:string[];digest:string};
function OrganizationBusyPolicy({canAdmin,disabled,onRefresh}:{canAdmin:boolean;disabled:boolean;onRefresh:()=>Promise<unknown>}){
 const tenant=getActiveTenantId()??'',ref=useRef<AbortController|null>(null),[review,setReview]=useState<BusyPolicyReview|null>(null),[policy,setPolicy]=useState<'refuse'|'forward'>('refuse'),[target,setTarget]=useState(''),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 useEffect(()=>{const clear=()=>{ref.current?.abort();ref.current=null;setReview(null);setConfirmed(false);setTarget('');setBusy(false);setNote('');};const hidden=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hidden);
  return()=>{ref.current?.abort();window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hidden);};},[tenant]);
 const selected=policy==='forward'?target:null;
 const ready=!!review?.eligible&&confirmed&&(policy==='refuse'||review.verifiedTargets.some(t=>t.id===target))&&(policy!==review.policy||selected!==review.targetId);
 async function act(save=false){
  if(!canAdmin||disabled||ref.current||!tenant||getActiveTenantId()!==tenant||!navigator.onLine||document.visibilityState!=='visible'||save&&!ready)return;
  const c=new AbortController();ref.current=c;setBusy(true);setNote('');
  try{const r=await fetch('/api/modules/callcommand-ai/product/ticket-routing/busy-policy',{method:save?'PATCH':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenant,...(save?{'Content-Type':'application/json'}:{})},...(save?{body:JSON.stringify({digest:review!.digest,policy,targetId:selected,confirmed:true})}:{})});
   const v=await r.json() as BusyPolicyReview;if(c.signal.aborted||getActiveTenantId()!==tenant)return;
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store'))throw Error('Unable to confirm this saved busy policy. Reload the current review.');
   if(!['refuse','forward','queue','voicemail'].includes(v.policy)||typeof v.eligible!=='boolean'||!Array.isArray(v.affectedLines)||!Array.isArray(v.verifiedTargets)||!Array.isArray(v.reasons)||!/^[0-9a-f]{64}$/.test(v.digest)||
     save&&(v.policy!==policy||v.targetId!==selected||v.runtimeVersion!==review!.runtimeVersion+1))throw Error('Exact saved busy policy unconfirmed.');
   setReview(v);setConfirmed(false);setPolicy(v.policy==='forward'?'forward':'refuse');setTarget(v.targetId??'');
   if(save){setNote('Saved the organization fallback for future busy calls. No number was activated, no lane or billing change was made, and no call was placed.');await onRefresh();}
  }catch(e){if(!c.signal.aborted){setReview(null);setConfirmed(false);setNote(e instanceof Error?e.message:'Saved busy policy unavailable.');}}
  finally{if(ref.current===c){ref.current=null;setBusy(false);}}
 }
 if(!canAdmin)return null;
 const label={refuse:'Ask caller to try again later or explicitly request follow-up (if receptionist fallback is callback)',forward:'Forward directly to a verified human destination',queue:'Existing overflow queue',voicemail:'Existing voicemail'};
 return <section style={{...panel,minWidth:0,overflowWrap:'anywhere'}} aria-label="Organization busy call fallback">
  <Heading icon={<Users/>} title="When all assistants are busy" subtitle="Configure what happens before an AI lane can be admitted. The same fallback applies across this organization, not only the selected number."/>
  <button type="button" style={quiet} disabled={disabled||busy} onClick={()=>void act()}>{busy?'Reviewing current policy...':'Review organization busy fallback'}</button>
  {review&&<div style={{display:'grid',gap:10,marginTop:12}}>
   <strong>Current policy: {label[review.policy]}{review.policy==='forward'?' — '+(review.verifiedTargets.find(t=>t.id===review.targetId)?.label??'Current forward target unavailable'):''}</strong>
   <details><summary>{review.affectedLines.length} affected saved phone {review.affectedLines.length===1?'line':'lines'}</summary><ul>{review.affectedLines.map(l=><li key={l.id}>{l.name}</li>)}</ul></details>
   {review.reasons.map(r=><p key={r} role="status" style={{margin:0,color:'#fde68a'}}>{r}</p>)}
   {review.eligible&&<><Field label="Busy caller fallback"><select style={field} value={policy} disabled={busy||disabled} onChange={e=>{setPolicy(e.target.value==='forward'?'forward':'refuse');setConfirmed(false);}}><option value="refuse">Ask caller to try later (no transfer). Callback-enabled receptionists offer an internal follow-up choice.</option><option value="forward" disabled={!review.verifiedTargets.length}>Forward to a verified human destination</option></select></Field>
   {policy==='forward'&&<><Field label="Verified busy fallback destination"><select style={field} value={target} disabled={disabled||busy} onChange={e=>{setTarget(e.target.value);setConfirmed(false);}}><option value="">Select verified destination</option>{review.verifiedTargets.map(t=><option key={t.id} value={t.id}>{t.label}</option>)}</select></Field>
    <p style={{margin:0,color:'#fde68a'}}>Direct forwarding is not an AI conversation or caller identity check, does not create a ticket automatically, and does not use the AI transfer-hours schedule. Future calls may incur normal carrier usage charges. Choose only a destination staffed to receive these calls.</p></>}
   {['queue','voicemail'].includes(review.policy)&&<p style={{margin:0}}>The historical queue or voicemail policy is retained until you explicitly replace it. This editor cannot enable recording or an overflow queue.</p>}
   <label style={{display:'flex',gap:8,alignItems:'flex-start'}}><input type="checkbox" checked={confirmed} disabled={busy||disabled} onChange={e=>setConfirmed(e.target.checked)}/><span>I reviewed all affected lines and the future caller handling{policy==='forward'?', including future carrier usage':''}.</span></label>
   <button type="button" style={primary} disabled={disabled||busy||!ready} onClick={()=>void act(true)}>Save reviewed busy fallback</button></>}
  </div>}{note&&<p role="status">{note}</p>}
 </section>;
}

function UsageWorkspace({ commercial, lanePrice, canAdmin, busy, onCheckout }: { commercial: Row | null; lanePrice: number | null; canAdmin: boolean; busy: string; onCheckout: (quantity: number) => void }) {
  const currentAdditional = firstNumber(commercial, ['capacity.additional', 'concurrency.additional']) ?? 0;
  const pendingAdditional = firstNumber(commercial, ['capacity.pendingAdditional', 'concurrency.pendingAdditional']) ?? 0;
  const [quantity, setQuantity] = useState(Math.max(0, pendingAdditional || currentAdditional));
  const [confirmed, setConfirmed] = useState(false);
  useEffect(() => {
    setQuantity(Math.max(0, pendingAdditional || currentAdditional));
    setConfirmed(false);
  }, [currentAdditional, pendingAdditional]);
  const values = [
    ['Included lanes', firstNumber(commercial, ['capacity.base', 'capacity.included', 'concurrency.base'])], ['Additional lanes', firstNumber(commercial, ['capacity.additional', 'concurrency.additional'])],
    ['Pending paid lanes', firstNumber(commercial, ['capacity.pendingAdditional', 'concurrency.pendingAdditional'])], ['Total capacity', firstNumber(commercial, ['capacity.effective', 'capacity.total', 'concurrency.effective'])],
    ['Active calls', firstNumber(commercial, ['capacity.active', 'concurrency.active'])], ['Available now', firstNumber(commercial, ['capacity.available', 'concurrency.available'])],
  ];
  const projectedMonthly = lanePrice === null ? null : lanePrice * quantity;
  const billingStatus = firstText(commercial, ['capacity.billingStatus']) || 'inactive';
  const noChange = quantity === currentAdditional && pendingAdditional === 0;
  return <div style={{ display: 'grid', gap: space.lg }}>
    <section style={panel}>
      <Heading icon={<Activity/>} title="Concurrent call capacity" subtitle="One lane allows one simultaneous AI call. Phone-number count and call capacity are separate."/>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 9 }}>
        {values.map(([label, value]) => <div key={label as string} style={{ padding: 12, border: '1px solid rgba(94,234,212,.14)', borderRadius: 9 }}><div style={{ fontSize: 25, fontWeight: 900 }}>{value === null ? '—' : value}</div><small style={{ color: semantic.textMuted }}>{label}</small></div>)}
      </div>
    </section>
    <section style={panel}>
      <Heading icon={<CircleDollarSign/>} title="Set the paid additional-lane total" subtitle={lanePrice === null ? 'Pricing is not available from OperatorOS, so no price is being assumed.' : `Each additional lane is ${new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(lanePrice)} per month. Enter the total number of paid lanes you want.`}/>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(170px,1fr))', gap: 9, marginBottom: 13 }}>
        <div style={{ padding: 10, background: '#07151c', borderRadius: 8 }}><small style={{ color: semantic.textMuted }}>Current paid quantity</small><div style={{ fontWeight: 800, marginTop: 3 }}>{currentAdditional}</div></div>
        <div style={{ padding: 10, background: '#07151c', borderRadius: 8 }}><small style={{ color: semantic.textMuted }}>Requested paid quantity</small><div style={{ fontWeight: 800, marginTop: 3 }}>{quantity}</div></div>
        <div style={{ padding: 10, background: '#07151c', borderRadius: 8 }}><small style={{ color: semantic.textMuted }}>Capacity after Stripe confirms the change</small><div style={{ fontWeight: 800, marginTop: 3 }}>{quantity + 1}</div></div>
        <div style={{ padding: 10, background: '#07151c', borderRadius: 8 }}><small style={{ color: semantic.textMuted }}>Requested recurring lane total</small><div style={{ fontWeight: 800, marginTop: 3 }}>{projectedMonthly === null ? 'Not available' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(projectedMonthly)}</div></div>
      </div>
      <p style={{ color: semantic.textMuted, fontSize: 13 }}>Billing status: {billingStatus}. Adding lanes can create an immediate prorated charge. Setting zero schedules cancellation at the end of the current billing period. Capacity changes only after Stripe confirms the billing change.</p>
      <div style={{ display: 'flex', gap: 9, alignItems: 'end', flexWrap: 'wrap' }}>
        <Field label="Desired total additional paid lanes"><input style={{ ...field, width: 150 }} type="number" min={0} max={100} value={quantity} onChange={event => { const parsed = Number(event.target.value); setQuantity(Math.max(0, Math.min(100, Number.isFinite(parsed) ? Math.trunc(parsed) : 0))); setConfirmed(false); }}/></Field>
        <label style={{ maxWidth: 560, color: quantity === 0 ? '#fda4af' : '#fde68a', display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13 }}><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)}/><span>{quantity === 0 ? 'I confirm that all paid lanes should be removed by canceling the dedicated lane subscription at the end of its current billing period.' : 'I confirm this desired paid quantity and understand that Stripe may bill a prorated subscription change without opening Checkout.'}</span></label>
        <button style={{ ...primary, ...(quantity === 0 ? { background: '#9f1239' } : {}), ...disabledStyle(canAdmin && !busy && lanePrice !== null && confirmed && !noChange) }} disabled={!canAdmin || !!busy || lanePrice === null || !confirmed || noChange} onClick={() => onCheckout(quantity)}><CreditCard size={15}/>{busy === 'lane-checkout' ? 'Submitting…' : quantity === 0 ? 'Schedule paid-lane cancellation' : 'Submit paid lane quantity'}</button>
      </div>
    </section>
  </div>;
}
