'use client';
import PropertyPrivateEvidence from './PropertyPrivateEvidence';
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import PropertyPolicyIndexIntake from './PropertyPolicyIndexIntake';
import PropertyPolicyEditionBatch from './PropertyPolicyEditionBatch';
import PropertyPolicyPreparationStart from './PropertyPolicyPreparationStart';
import PropertyPolicyPreparationTarget from './PropertyPolicyPreparationTarget';
import PropertyPolicyPreparationTargetBatch from './PropertyPolicyPreparationTargetBatch';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {matchesIndexedPolicyVersion,matchesOpenedPolicyRequest,matchesPolicyBatch,type PolicyVersionInput,type PolicyRequestInput,type PolicyBatchInput} from './property-policy-creation-receipt';
const root='/api/modules/hoa-property-management/policy-records';
const card={...cardStyle,display:'grid',gap:space.sm,padding:space.md,minWidth:0} as const;
const field={display:'grid',gap:4,minWidth:0} as const;
const wrap={overflowWrap:'anywhere',whiteSpace:'pre-wrap'} as const;
const ref=(id:string)=>'/'+encodeURIComponent(id);
type Doc={id:string;title:string;revision:number;sourceRef:string;note:string;digest:string;canSupersede?:boolean};
type State='open'|'working'|'closed'|'withdrawn';
type Target={sequence:number;dueOn:string};
type Entry={id:string;preparationTarget?:Target;documentId:string;requestedRevision:number;requestedDigest:string;purpose:string;state:State;version:number;canWithdraw?:boolean};
type QueueRow=Pick<Entry,'id'|'documentId'|'requestedRevision'|'requestedDigest'|'state'|'version'>&{title:string;superseded:boolean;preparationTarget?:Target};
type Detail={request:Entry;preparationTarget?:Target;document:Doc;requestedVersionSuperseded?:boolean;canStart:boolean;canClose:boolean;canWithdraw:boolean;canRecallPrepared?:true;canDownloadRecallReceipt?:true;transferCurrentOfficerId?:string|null;replacementSource?:Doc;
  events:Array<{id:string;state:State;note:string;responseRef:string|null;occurredAt:string}>};
type Overview={documents:Doc[];requests:Entry[];officers:Array<{id:string;name:string}>;
 preparationQueue?:QueueRow[];queueWithheld?:boolean;moreAssigned?:boolean};
type PreparationReceipt={schemaVersion:1;state:'internal-preparation-closed';requestId:string;requestVersion:number;
  documentId:string;documentRevision:number;documentDigest:string;closedEventId:string;closedAt:string};
type RecallReceipt={schemaVersion:1;state:'internal-preparation-recalled';requestId:string;requestVersion:number;documentId:string;
  documentRevision:number;documentDigest:string;closedEventId:string;closedAt:string;recallEventId:string;recalledAt:string};
type RecallCommand={expectedVersion:number;documentDigest:string;closedEventId:string;reason:string;recallConfirmed:true};
type TransferCommand={expectedVersion:number;documentDigest:string;officerId:string;reason:string;closedEventId?:string;transferConfirmed:true};
type TransferReceipt={oldRequestId:string;oldVersion:number;eventId:string;newRequestId:string;documentId:string;revision:number;digest:string;
 officerId:string;reason:string;purpose:string;transferredAt:string;closedEventId?:string};
type SourceReplacementCommand={expectedVersion:number;documentDigest:string;latestRevision:number;latestDigest:string;reason:string;closedEventId?:string;replacementConfirmed:true};
type SourceReplacementReceipt={oldRequestId:string;oldVersion:number;eventId:string;newRequestId:string;documentId:string;previousRevision:number;previousDigest:string;revision:number;digest:string;purpose:string;reason:string;replacedAt:string;closedEventId?:string};
type ClosureEntry={requestId:string;eventId:string;expectedVersion:number;documentDigest:string;note:string;responseRef:string};
type ClosureCommand={entries:ClosureEntry[];eachPreparationConfirmed:true};
type ClosureReceipt={requestId:string;eventId:string;documentId:string;documentDigest:string;version:number;closedAt:string};
type PreparationCommand={expectedVersion:number;state:'working'|'closed';note:string;responseRef:string|null};
type Draft={path:string;body:PolicyVersionInput;type:'save';id:string;versionId:string;target:'document'}|
 {path:string;body:PolicyRequestInput;type:'request';id:string;target:'request'}|
 {path:string;body:PolicyBatchInput;type:'batch';id:string;target:'batch'}|
 {path:string;body:PreparationCommand;type:'status';id:string;target:'request';source:Entry;eventId:string}|
 {path:string;body:RecallCommand;type:'recall';id:string;target:'request';source:Entry;eventId:string;closedAt:string}|
 {path:string;body:TransferCommand;type:'transfer';id:string;target:'request';source:Entry;eventId:string}|
 {path:string;body:SourceReplacementCommand;type:'replace-source';id:string;target:'request';source:Entry;eventId:string}|
 {path:string;body:unknown;type:'withdrawal';id:string;target:'request';expectedVersion:number;reopenTimeline:boolean};
const statuses={open:'Open',working:'In preparation',closed:'Closed internally',withdrawn:'Withdrawn'};
const errors:Record<number,string>={400:'Check the internal record fields. References are plain IDs, not links.',
  401:'Sign in again.',403:'Current HOA manager access is required.',404:'The document or request is not available.',
  409:'This version or status changed. Reload the record before trying again.'};
class RecordError extends Error{constructor(readonly status:number){super(errors[status]??'Could not confirm the operation.');}}
async function request<T>(tenantId:string,path:string,signal:AbortSignal,body?:unknown,method:'PUT'|'POST'='PUT'):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw new RecordError(403);
  const response=await fetch(root+path,{method:body===undefined?'GET':method,cache:'no-store',signal,credentials:'same-origin',redirect:'error',
    headers:{'X-Tenant-Id':tenantId,...(body===undefined?{}:{'Content-Type':'application/json'})},
    ...(body===undefined?{}:{body:JSON.stringify(body)})});
  if(getActiveTenantId()!==tenantId)throw new RecordError(403);
  if(!response.ok)throw new RecordError(response.status);
  const data=await response.json() as T;
  if(getActiveTenantId()!==tenantId)throw new RecordError(403);
  return data;
}

/** Render only for a current, unfenced HOA manager. */
export default function PropertyPolicyRecords({tenantId}:{tenantId:string}){
  return <Desk tenantId={tenantId} key={tenantId}/>;
}
function Desk({tenantId}:{tenantId:string}){
  const [overview,setOverview]=useState<Overview|null>(null);
  const [doc,setDoc]=useState<{versions:Doc[];canSupersede:boolean}|null>(null);
  const [detail,setDetail]=useState<Detail|null>(null);
  const [selectedVersion,setSelectedVersion]=useState('');
  const [batchSelection,setBatchSelection]=useState<Doc[]>([]);
  const [batchFormKey,setBatchFormKey]=useState(0);
  const [closureSelection,setClosureSelection]=useState<Detail[]>([]);
  const [packetSelection,setPacketSelection]=useState<Detail[]>([]);
  const [pendingClosure,setPendingClosure]=useState<ClosureCommand|null>(null);
  const [drafting,setDrafting]=useState<'new'|'supersede'|null>(null);
  const [error,setError]=useState('');
  const [note,setNote]=useState('');
  const [busy,setBusy]=useState(false);
  const [retry,setRetry]=useState<Draft|null>(null);
  const active=useRef<AbortController|null>(null);
  const pending=useRef<Draft|null>(null);
  const detailAnchor=useRef<HTMLElement|null>(null);
  const focusPrepared=useRef(false);
  useEffect(()=>{if(detail&&focusPrepared.current){focusPrepared.current=false;detailAnchor.current?.focus();}},[detail]);
  const run=useCallback(async(fn:(signal:AbortSignal)=>Promise<void>)=>{
    if(active.current)return;
    const controller=new AbortController();active.current=controller;setBusy(true);setError('');setNote('');
    try{await fn(controller.signal);}
    catch(cause){
      if(!controller.signal.aborted){
        if(cause instanceof RecordError&&[401,403].includes(cause.status)){
          setPacketSelection([]);setOverview(null);setDoc(null);setDetail(null);setDrafting(null);setBatchSelection([]);setClosureSelection([]);setPendingClosure(null);pending.current=null;setRetry(null);
        }
        setError(cause instanceof RecordError?cause.message:'Could not confirm the operation. Retry the same request.');
      }
    }finally{if(active.current===controller){active.current=null;if(!controller.signal.aborted)setBusy(false);}}
  },[]);
  const load=useCallback(async(signal:AbortSignal)=>{
    const next=await request<Overview>(tenantId,'',signal);
    if(!signal.aborted){
      setOverview(next);
      setPacketSelection(prior=>prior.filter(d=>next.requests.some(r=>r.id===d.request.id&&r.version===d.request.version&&r.state==='closed'&&r.requestedDigest===d.request.requestedDigest)));
      setClosureSelection(prior=>prior.filter(d=>next.preparationQueue?.some(row=>row.id===d.request.id&&row.version===d.request.version&&row.requestedDigest===d.request.requestedDigest&&row.state==='working')));
      setDetail(prior=>prior&&next.requests.some(row=>row.id===prior.request.id&&row.version===prior.request.version)?prior:null);
    }
  },[tenantId]);
  const refresh=useCallback(()=>void run(load),[load,run]);
  useEffect(()=>{refresh();return()=>{active.current?.abort();active.current=null;pending.current=null;};},[refresh]);
  async function readDoc(id:string,signal:AbortSignal){
    const data=await request<{versions:Doc[];canSupersede:boolean}>(tenantId,'/documents'+ref(id),signal);
    if(!signal.aborted){setDoc(data);setSelectedVersion(String(data.versions[0]?.revision??''));}
  }
  async function readRequest(id:string,signal:AbortSignal){
    const data=await request<Detail>(tenantId,'/requests'+ref(id),signal);
    if(!signal.aborted)setDetail(data);
  }
  function chooseDoc(id:string){
    setDoc(null);setDetail(null);setDrafting(null);
    if(id)void run(signal=>readDoc(id,signal));
  }
  function chooseRequest(id:string){
    setDetail(null);setDoc(null);setDrafting(null);
    if(id)void run(signal=>readRequest(id,signal));
  }
  function openAssigned(row:QueueRow){
    if(active.current||pending.current)return;
    setDetail(null);setDoc(null);setDrafting(null);focusPrepared.current=false;
    void run(async signal=>{
      let exact:Detail;
      try{exact=await request<Detail>(tenantId,'/requests'+ref(row.id),signal);}
      catch(cause){
        if(cause instanceof RecordError&&[404,409].includes(cause.status)&&!signal.aborted)await load(signal);
        throw cause;
      }
      if(signal.aborted)return;
      const r=exact.request,d=exact.document;
      if(r.id!==row.id||r.documentId!==row.documentId||r.requestedRevision!==row.requestedRevision||
        r.requestedDigest!==row.requestedDigest||r.version!==row.version||r.state!==row.state||
        d.id!==row.documentId||d.revision!==row.requestedRevision||d.digest!==row.requestedDigest||
        (row.state==='open'?!exact.canStart:row.state==='working'?!exact.canClose:true)){
        await load(signal);
        if(!signal.aborted)setError('The exact request changed or is no longer yours to prepare. Review the refreshed queue.');
        return;
      }
      focusPrepared.current=true;setDetail(exact);
    });
  }
  function reviewClosure(row:QueueRow){
    if(active.current||pending.current||pendingClosure||row.state!=='working')return;
    if(closureSelection.some(d=>d.request.id===row.id)){setClosureSelection(prev=>prev.filter(d=>d.request.id!==row.id));return;}
    if(closureSelection.length>=5)return;
    void run(async signal=>{const d=await request<Detail>(tenantId,'/requests'+ref(row.id),signal);
      if(signal.aborted)return;
      if(!d.canClose||d.request.state!=='working'||d.request.id!==row.id||d.request.version!==row.version||
        d.request.requestedDigest!==row.requestedDigest||d.request.documentId!==row.documentId||d.document.id!==row.documentId||
        d.document.revision!==row.requestedRevision||d.document.digest!==row.requestedDigest)throw new RecordError(409);
      setClosureSelection(prev=>[...prev,d]);
    });
  }
  function closeCohort(command:ClosureCommand,recover=false){
    if(active.current||pending.current)return;
    if(!recover)setPendingClosure(command);
    void run(async signal=>{
      try{
        const result=await request<{receipts:ClosureReceipt[]}>(tenantId,'/preparation-closure-cohort'+(recover?'/recover':''),signal,command,recover?'POST':'PUT');
        if(signal.aborted)return;
        if(!Array.isArray(result?.receipts)||result.receipts.length!==command.entries.length||
           command.entries.some((entry,i)=>{const r=result.receipts[i],d=closureSelection.find(d=>d.request.id===entry.requestId);return !r||!d||
             r.requestId!==entry.requestId||r.eventId!==entry.eventId||r.documentId!==d.request.documentId||r.documentDigest!==entry.documentDigest||
             r.version!==entry.expectedVersion+1||!Number.isFinite(Date.parse(r.closedAt));}))throw Error('Unconfirmed exact closure');
        setPendingClosure(null);setClosureSelection([]);await load(signal);setNote('Separate internal preparations closed and verified. Nothing was released or sent.');
      }catch(e){if(!recover&&e instanceof RecordError&&[400,401,403,404,409].includes(e.status)){setPendingClosure(null);setClosureSelection([]);}throw e;}
    });
  }
  function downloadBoardPacket(){
    if(active.current||pending.current||packetSelection.length<2||packetSelection.length>5)return;
    const reviewed=[...packetSelection].sort((a,b)=>a.request.id.localeCompare(b.request.id));
    const entries=reviewed.map(d=>({requestId:d.request.id,expectedVersion:d.request.version,documentDigest:d.request.requestedDigest,closedEventId:d.events.find(e=>e.state==='closed')!.id}));
    void run(async signal=>{
      const packet=await request<{schemaVersion:1;state:string;packetDigest:string;records:Omit<PreparationReceipt,'schemaVersion'|'state'>[]}>(tenantId,'/board-preparation-packet',signal,{entries},'POST');
      if(signal.aborted||getActiveTenantId()!==tenantId)return;
      if(packet.schemaVersion!==1||packet.state!=='internal-board-preparation-index'||!Array.isArray(packet.records)||packet.records.length!==reviewed.length||!/^[a-f0-9]{64}$/.test(packet.packetDigest))throw new RecordError(409);
      const records=packet.records.map((r,i)=>{
        const d=reviewed[i],e=entries[i],closed=d.events.find(ev=>ev.state==='closed');
        if(r.requestId!==e.requestId||r.requestVersion!==e.expectedVersion||r.documentId!==d.document.id||
          r.documentRevision!==d.document.revision||r.documentDigest!==e.documentDigest||r.closedEventId!==e.closedEventId||
          Date.parse(r.closedAt)!==Date.parse(closed?.occurredAt??''))throw new RecordError(409);
        return {requestId:r.requestId,requestVersion:r.requestVersion,documentId:r.documentId,documentRevision:r.documentRevision,
          documentDigest:r.documentDigest,closedEventId:r.closedEventId,closedAt:r.closedAt};
      });
      const blob=new Blob([JSON.stringify({schemaVersion:1,state:packet.state,packetDigest:packet.packetDigest,records},null,2)+'\n'],{type:'application/json'});
      const url=URL.createObjectURL(blob),anchor=document.createElement('a');anchor.href=url;anchor.download='hoa-private-board-preparation-index.json';anchor.click();
      window.setTimeout(()=>URL.revokeObjectURL(url),1000);setNote('Private redacted preparation index downloaded. No source records were released.');
    });
  }
  function downloadPreparationReceipt(){
    if(active.current||pending.current||detail?.request.state!=='closed')return;
    const selected=detail.request,chosen=detail.document;
    const closure=detail.events.filter(event=>event.state==='closed');
    if(closure.length!==1)return;
    void run(async signal=>{
      const {schemaVersion,state,requestId,requestVersion,documentId,documentRevision,documentDigest,closedEventId,closedAt}=
        await request<PreparationReceipt>(tenantId,'/requests'+ref(selected.id)+'/preparation-receipt?expectedVersion='+selected.version,signal);
      if(signal.aborted||getActiveTenantId()!==tenantId)return;
      if(schemaVersion!==1||state!=='internal-preparation-closed'||requestId!==selected.id||requestVersion!==selected.version||
        documentId!==selected.documentId||documentId!==chosen.id||documentRevision!==selected.requestedRevision||
        documentRevision!==chosen.revision||documentDigest!==selected.requestedDigest||documentDigest!==chosen.digest||
        closedEventId!==closure[0].id||closedAt!==closure[0].occurredAt)throw new RecordError(409);
      const blob=new Blob([JSON.stringify({schemaVersion,state,requestId,requestVersion,documentId,documentRevision,documentDigest,closedEventId,closedAt},null,2)+'\n'],
        {type:'application/json'});
      const url=URL.createObjectURL(blob);
      const anchor=document.createElement('a');anchor.href=url;anchor.download='hoa-internal-preparation-receipt.json';anchor.click();
      window.setTimeout(()=>URL.revokeObjectURL(url),1000);
      setNote('Internal receipt downloaded. No document was released or sent.');
    });
  }
  function exactRecall(receipt:RecallReceipt,selected:Entry,closed:{id:string;occurredAt:string},eventId:string,expectedVersion:number){
    return receipt?.schemaVersion===1&&receipt.state==='internal-preparation-recalled'&&receipt.requestId===selected.id&&
      receipt.requestVersion===expectedVersion&&receipt.documentId===selected.documentId&&receipt.documentRevision===selected.requestedRevision&&
      receipt.documentDigest===selected.requestedDigest&&receipt.closedEventId===closed.id&&receipt.closedAt===closed.occurredAt&&
      receipt.recallEventId===eventId&&typeof receipt.recalledAt==='string'&&Number.isFinite(Date.parse(receipt.recalledAt));
  }
  function recallPrepared(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!detail?.canRecallPrepared||detail.request.state!=='closed'||pending.current||active.current)return;
    const closed=detail.events.filter(row=>row.state==='closed');
    if(closed.length!==1)return;
    const form=new FormData(event.currentTarget);if(form.get('confirm')!=='on')return;
    const source=detail.request,eventId=crypto.randomUUID();
    save({id:source.id,path:'/requests'+ref(source.id)+'/recalls'+ref(eventId),type:'recall',target:'request',source,eventId,closedAt:closed[0].occurredAt,
      body:{expectedVersion:source.version,documentDigest:source.requestedDigest,closedEventId:closed[0].id,reason:String(form.get('reason')??'').trim(),recallConfirmed:true}});
  }
  async function exactTransfer(receipt:TransferReceipt,draft:Extract<Draft,{type:'transfer'}>){
    const {source,body,eventId}=draft;
    const data=new TextEncoder().encode(JSON.stringify(['hoa-policy-request-transfer-v1',tenantId,source.id,eventId]));
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),n=>n.toString(16).padStart(2,'0')).join('');
    const successor=`${hash.slice(0,8)}-${hash.slice(8,12)}-8${hash.slice(13,16)}-8${hash.slice(17,20)}-${hash.slice(20,32)}`;
    return receipt?.oldRequestId===source.id&&receipt.oldVersion===body.expectedVersion+1&&receipt.eventId===eventId&&receipt.newRequestId===successor&&
      receipt.documentId===source.documentId&&receipt.revision===source.requestedRevision&&receipt.digest===source.requestedDigest&&
      receipt.officerId===body.officerId&&receipt.reason===body.reason&&receipt.purpose===source.purpose&&receipt.closedEventId===body.closedEventId&&
      typeof receipt.transferredAt==='string'&&Number.isFinite(Date.parse(receipt.transferredAt));
  }
  function transferRequest(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!detail?.canWithdraw||detail.transferCurrentOfficerId===undefined||pending.current||active.current)return;
    const form=new FormData(event.currentTarget),officerId=String(form.get('officer')??'');
    if(form.get('confirm')!=='on'||!officerId||officerId===detail.transferCurrentOfficerId||!globalThis.crypto?.subtle)return;
    const source=detail.request,eventId=crypto.randomUUID();
    save({id:source.id,path:'/requests'+ref(source.id)+'/transfers'+ref(eventId),type:'transfer',target:'request',source,eventId,
      body:{expectedVersion:source.version,documentDigest:source.requestedDigest,officerId,reason:String(form.get('reason')??'').trim(),transferConfirmed:true}});
  }
  function reprepare(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!detail?.canRecallPrepared||detail.request.state!=='closed'||detail.transferCurrentOfficerId===undefined||pending.current||active.current||!globalThis.crypto?.subtle)return;
    const closed=detail.events.filter(row=>row.state==='closed'),form=new FormData(event.currentTarget),officerId=String(form.get('officer')??'');
    if(closed.length!==1||form.get('confirm')!=='on'||!officerId||officerId===detail.transferCurrentOfficerId)return;
    const source=detail.request,eventId=crypto.randomUUID();save({id:source.id,path:'/requests'+ref(source.id)+'/transfers'+ref(eventId),type:'transfer',target:'request',source,eventId,
      body:{expectedVersion:source.version,documentDigest:source.requestedDigest,closedEventId:closed[0].id,officerId,reason:String(form.get('reason')??'').trim(),transferConfirmed:true}});
  }
  async function showTransfer(receipt:TransferReceipt,signal:AbortSignal){
    pending.current=null;setRetry(null);setDetail(null);setDoc(null);
    setNote(receipt.closedEventId?'Prior preparation recalled and fresh preparation assigned to another eligible officer. No document was released.':'Preparation transferred. The old request is withdrawn and the new officer has the same frozen document version. No document was released.');
    await load(signal);if(!signal.aborted)await readRequest(receipt.newRequestId,signal);
  }
  function checkTransfer(draft:Extract<Draft,{type:'transfer'}>){
    if(active.current||pending.current!==draft)return;
    void run(async signal=>{
      let receipt:TransferReceipt;
      try{
        receipt=await request<TransferReceipt>(tenantId,draft.path+'/recover',signal,draft.body,'POST');
        if(!await exactTransfer(receipt,draft))throw Error('Unverified transfer receipt');
      }catch(cause){
        if(signal.aborted)return;
        if(cause instanceof RecordError&&[401,403].includes(cause.status))throw cause;
        setDetail(null);setError('Could not confirm the original transfer. No request was transferred again.');return;
      }
      if(!signal.aborted)await showTransfer(receipt,signal);
    });
  }
  async function exactReplacement(receipt:SourceReplacementReceipt,draft:Extract<Draft,{type:'replace-source'}>){
    const {source,body,eventId}=draft,data=new TextEncoder().encode(JSON.stringify(['hoa-policy-request-replacement-v1',tenantId,source.id,eventId]));
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),n=>n.toString(16).padStart(2,'0')).join('');
    const successor=`${hash.slice(0,8)}-${hash.slice(8,12)}-8${hash.slice(13,16)}-8${hash.slice(17,20)}-${hash.slice(20,32)}`;
    return receipt?.oldRequestId===source.id&&receipt.oldVersion===body.expectedVersion+1&&receipt.eventId===eventId&&receipt.newRequestId===successor&&receipt.documentId===source.documentId&&receipt.previousRevision===source.requestedRevision&&receipt.previousDigest===source.requestedDigest&&receipt.revision===body.latestRevision&&receipt.digest===body.latestDigest&&receipt.reason===body.reason&&receipt.closedEventId===body.closedEventId&&receipt.purpose===source.purpose&&typeof receipt.replacedAt==='string'&&Number.isFinite(Date.parse(receipt.replacedAt));
  }
  function replaceSource(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!detail||!(detail.canWithdraw||detail.canRecallPrepared)||!detail.replacementSource||pending.current||active.current||!globalThis.crypto?.subtle)return;
    const source=detail.request,target=detail.replacementSource,form=new FormData(event.currentTarget),eventId=crypto.randomUUID();
    if(target.id!==source.documentId||target.revision<=source.requestedRevision||form.get('confirm')!=='on')return;
    const closed=detail.events.filter(e=>e.state==='closed');if(source.state==='closed'&&(!detail.canRecallPrepared||closed.length!==1))return;
    save({id:source.id,path:'/requests'+ref(source.id)+'/replace-source'+ref(eventId),type:'replace-source',target:'request',source,eventId,body:{expectedVersion:source.version,documentDigest:source.requestedDigest,latestRevision:target.revision,latestDigest:target.digest,...(source.state==='closed'?{closedEventId:closed[0].id}:{}),reason:String(form.get('reason')??'').trim(),replacementConfirmed:true}});
  }
  async function showReplacement(receipt:SourceReplacementReceipt,signal:AbortSignal){
    pending.current=null;setRetry(null);setDetail(null);setDoc(null);
    setNote(receipt.closedEventId?'Prior closure retained and recalled; fresh preparation of the latest exact policy version is assigned to the same officer. No document was released.':'Old preparation request withdrawn. A new request for the latest exact policy version is assigned to the same officer. No document was released.');
    await load(signal);if(!signal.aborted)await readRequest(receipt.newRequestId,signal);
  }
  function checkReplacement(draft:Extract<Draft,{type:'replace-source'}>){
    if(active.current||pending.current!==draft)return;
    void run(async signal=>{try{const receipt=await request<SourceReplacementReceipt>(tenantId,draft.path+'/recover',signal,draft.body,'POST');if(!await exactReplacement(receipt,draft))throw Error();if(!signal.aborted)await showReplacement(receipt,signal);}catch(cause){if(signal.aborted)return;if(cause instanceof RecordError&&[401,403].includes(cause.status))throw cause;setDetail(null);setError('Could not confirm the original version replacement. Nothing was resubmitted.');}});
  }
  function downloadRecallReceipt(){
    if(active.current||pending.current||!detail?.canDownloadRecallReceipt||detail.request.state!=='withdrawn')return;
    const selected=detail.request,closed=detail.events.filter(row=>row.state==='closed'),withdrawn=detail.events.filter(row=>row.state==='withdrawn');
    if(closed.length!==1||withdrawn.length!==1)return;
    void run(async signal=>{
      const receipt=await request<RecallReceipt>(tenantId,'/requests'+ref(selected.id)+'/recall-receipt?expectedVersion='+selected.version,signal);
      if(signal.aborted||getActiveTenantId()!==tenantId)return;
      if(!exactRecall(receipt,selected,closed[0],withdrawn[0].id,selected.version)||receipt.recalledAt!==withdrawn[0].occurredAt)throw new RecordError(409);
      // Build an allowlisted redacted artifact rather than copying the response wholesale.
      const {schemaVersion,state,requestId,requestVersion,documentId,documentRevision,documentDigest,closedEventId,closedAt,recallEventId,recalledAt}=receipt;
      const blob=new Blob([JSON.stringify({schemaVersion,state,requestId,requestVersion,documentId,documentRevision,documentDigest,closedEventId,closedAt,recallEventId,recalledAt},null,2)+'\n'],{type:'application/json'});
      const url=URL.createObjectURL(blob);const anchor=document.createElement('a');anchor.href=url;anchor.download='hoa-internal-preparation-recall.json';anchor.click();
      window.setTimeout(()=>URL.revokeObjectURL(url),1000);setNote('Redacted recall receipt downloaded. No external copies were recalled.');
    });
  }
  function save(draft:Draft){
    pending.current=draft;
    void run(async signal=>{
      let transferReceipt:TransferReceipt|undefined,replacementReceipt:SourceReplacementReceipt|undefined;
      try{
        const result=await request<{request?:Entry;event?:Detail['events'][number]&{version:number}}>(tenantId,draft.path,signal,draft.body);
        if(draft.type==='save'&&!matchesIndexedPolicyVersion(result,draft.id,draft.versionId,draft.body))
          throw new Error('Could not confirm the exact indexed version.');
        if(draft.type==='request'&&!matchesOpenedPolicyRequest(result,draft.id,draft.body))
          throw new Error('Could not confirm the exact opened request.');
        if(draft.type==='batch'&&!matchesPolicyBatch(result,draft.id,draft.body))
          throw new Error('Could not confirm every exact preparation request.');
        if(draft.type==='status'){
          const r=result?.request,e=result?.event,b=draft.body,source=draft.source,expected=b.expectedVersion+1;
          if(!r||!e||r.id!==source.id||r.documentId!==source.documentId||r.requestedRevision!==source.requestedRevision||
            r.requestedDigest!==source.requestedDigest||r.state!==b.state||r.version!==expected||
            e.id!==draft.eventId||e.state!==b.state||e.version!==expected||e.note!==b.note||e.responseRef!==b.responseRef){
            throw new Error('Could not confirm the exact preparation receipt.');
          }
        }
        if(draft.type==='recall'&&!exactRecall(result as unknown as RecallReceipt,draft.source,
          {id:draft.body.closedEventId,occurredAt:draft.closedAt},draft.eventId,draft.body.expectedVersion+1))
          throw new Error('Could not confirm the exact prepared request recall.');
        if(draft.type==='replace-source'){
          const receipt=result as unknown as SourceReplacementReceipt;if(!await exactReplacement(receipt,draft))throw Error('Could not confirm the exact replacement receipt.');replacementReceipt=receipt;
        }
        if(draft.type==='transfer'){
          const receipt=result as unknown as TransferReceipt;
          if(!await exactTransfer(receipt,draft))throw Error('Could not confirm the exact transfer receipt.');
          transferReceipt=receipt;
        }
        if(draft.type==='withdrawal'&&(!result?.request||result.request.id!==draft.id||
          result.request.state!=='withdrawn'||result.request.version!==draft.expectedVersion+1)){
          throw new Error('Could not confirm the exact withdrawal receipt.');
        }
      }catch(cause){
        if(!signal.aborted){
          if(cause instanceof RecordError&&[400,401,403,404,409].includes(cause.status)){
            pending.current=null;setRetry(null);
            if([404,409].includes(cause.status)){setDoc(null);setDetail(null);setDrafting(null);}
          }else setRetry(draft);
        }
        throw cause;
      }
      if(signal.aborted)return;
      if(draft.type==='replace-source'&&replacementReceipt){await showReplacement(replacementReceipt,signal);return;}
      if(draft.type==='transfer'&&transferReceipt){await showTransfer(transferReceipt,signal);return;}
      pending.current=null;setRetry(null);setDrafting(null);setDoc(null);setDetail(null);
      if(draft.type==='batch'){
        setBatchSelection([]);setBatchFormKey(key=>key+1);
        setNote(`${draft.body.documents.length} private preparation requests recorded. This is not a release or proof of delivery.`);
        await load(signal);return;
      }
      if(draft.type==='recall'){
        setNote('Prepared request recalled. The assigned officer can no longer open this request or download its preparation receipt.');
        await load(signal);await readRequest(draft.id,signal);return;
      }
      if(draft.type==='withdrawal'){
        setNote('Request withdrawn. The assigned officer can no longer open this request.');
        await load(signal);
        if(draft.reopenTimeline){
          try{await readRequest(draft.id,signal);}
          catch(cause){
            // The action already succeeded. Do not reopen unverifiable evidence.
            if(!(cause instanceof RecordError&&[404,409].includes(cause.status)))throw cause;
          }
        }
        return;
      }
      setNote(draft.type==='save'?'Internal document version indexed.':draft.type==='request'?'Private internal request opened.':'Request status recorded.');
      if(draft.target==='document')await readDoc(draft.id,signal);else await readRequest(draft.id,signal);
      await load(signal);
    });
  }
  const locked=busy||Boolean(retry)||Boolean(pendingClosure);
  const latest=doc?.versions[0];
  const version=doc?.versions.find(item=>String(item.revision)===selectedVersion);
  function write(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!drafting||pending.current)return;
    const fields=new FormData(event.currentTarget),old=drafting==='supersede'?latest:null,id=old?.id??crypto.randomUUID();
    const versionId=crypto.randomUUID();
    save({id,versionId,path:'/documents'+ref(id)+'/versions'+ref(versionId),type:'save',target:'document',body:{
      title:old?.title??String(fields.get('title')??'').trim(),expectedRevision:old?.revision??null,
      sourceRef:String(fields.get('source')??'').trim(),note:String(fields.get('note')??'').trim(),
    }});
  }
  function start(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!version||pending.current)return;
    const fields=new FormData(event.currentTarget),id=crypto.randomUUID();
    save({id,path:'/requests'+ref(id),type:'request',target:'request',body:{documentId:version.id,revision:version.revision,digest:version.digest,
      officerId:String(fields.get('officer')??''),purpose:String(fields.get('purpose')??'').trim()}});
  }
  const batchStale=batchSelection.some(source=>!overview?.documents.some(d=>d.id===source.id&&d.revision===source.revision&&d.digest===source.digest));
  function openBatch(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(pending.current||batchStale||batchSelection.length<2||batchSelection.length>5)return;
    const fields=new FormData(event.currentTarget),id=crypto.randomUUID();
    save({id,path:'/request-batches'+ref(id),type:'batch',target:'batch',body:{
      documents:batchSelection.map(d=>({documentId:d.id,revision:d.revision,digest:d.digest})),officerId:String(fields.get('batchOfficer')??''),
      purpose:String(fields.get('batchPurpose')??'').trim(),
    }});
  }
  function withdraw(event:FormEvent<HTMLFormElement>,entry:Entry,reopenTimeline=false){
    event.preventDefault();
    if(pending.current||active.current||(entry.state!=='open'&&entry.state!=='working'))return;
    const fields=new FormData(event.currentTarget),id=entry.id;
    save({id,path:'/requests'+ref(id)+'/events'+ref(crypto.randomUUID()),type:'withdrawal',target:'request',
      expectedVersion:entry.version,reopenTimeline,body:{expectedVersion:entry.version,state:'withdrawn',
        note:String(fields.get('note')??'').trim(),responseRef:null}});
  }
  function move(event:FormEvent<HTMLFormElement>,state:Exclude<State,'open'>){
    event.preventDefault();if(!detail||pending.current)return;
    if(state==='withdrawn'){
      if(detail.canWithdraw)withdraw(event,detail.request,true);
      return;
    }
    const fields=new FormData(event.currentTarget),id=detail.request.id,eventId=crypto.randomUUID();
    save({id,path:'/requests'+ref(id)+'/events'+ref(eventId),type:'status',target:'request',source:detail.request,eventId,body:{
      expectedVersion:detail.request.version,state,note:String(fields.get('note')??'').trim(),responseRef:state==='closed'?String(fields.get('response')??'').trim():null,
    }});
  }
  const stateForm=(state:Exclude<State,'open'>,label:string)=> <form style={field} onSubmit={e=>move(e,state)} key={state+detail?.request.version}>
    <label style={field}>{label} reason<textarea name="note" rows={3} minLength={5} maxLength={600} required disabled={locked}/></label>
    {state==='closed'&&<label style={field}>Prepared internal reference<input name="response" minLength={4} maxLength={100} required disabled={locked}/></label>}
    <button style={buttonStyles.secondary} disabled={locked}>{label}</button>
  </form>;
  const withdrawable=overview?.requests.filter(row=>row.canWithdraw&&(row.state==='open'||row.state==='working'))??[];
  return <section aria-label="Private HOA document index and records requests" style={card}>
    <h2 style={{margin:0}}>Policy index and private records requests</h2>
    <p>Internal references only. No uploads, links, records delivery, notices, or legal determination.</p>
    {busy&&<p role="status">Working…</p>}{error&&<p role="alert">{error}</p>}{note&&<p role="status">{note}</p>}
    {retry?.type==='replace-source'&&<button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>checkReplacement(retry)}>Check saved version replacement without resubmitting</button>}
    {retry?.type==='transfer'&&<button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>checkTransfer(retry)}>Check saved transfer without resubmitting</button>}
    {retry&&<button type="button" style={buttonStyles.primary} disabled={busy} onClick={()=>save(retry)}>Retry the same operation</button>}
    <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={refresh}>Refresh private index</button>
    <button type="button" style={buttonStyles.secondary} disabled={locked}
      onClick={()=>{setDoc(null);setDetail(null);setDrafting('new');}}>Index a new policy record</button>
    <PropertyPolicyIndexIntake tenantId={tenantId} disabled={locked} onChanged={refresh}/>
    <PropertyPolicyEditionBatch tenantId={tenantId} documents={overview?.documents??[]} disabled={locked} onChanged={refresh}/>
    <label style={field}>Open policy record<select style={{width:'100%',minWidth:0}} value={latest?.id??''} disabled={locked} onChange={e=>chooseDoc(e.target.value)}>
      <option value="">Select a document</option>{overview?.documents.map(item=><option value={item.id} key={item.id}>{item.title}</option>)}
    </select></label>
    {overview&&overview.documents.length>=2&&<details style={card}>
      <summary>Prepare several current records together</summary>
      <p>Select 2 to 5 exact current indexed versions for one eligible officer and shared internal purpose. Each becomes a separate private request; no record is sent or released.</p>
      <form style={field} key={batchFormKey} onSubmit={openBatch}>
        <fieldset style={{...field,maxHeight:240,overflowY:'auto'}}><legend>Current indexed records ({batchSelection.length}/5)</legend>
          {overview.documents.map(d=>{const selected=batchSelection.some(item=>item.id===d.id);return <label key={d.id} style={{...wrap,display:'flex',gap:8,alignItems:'flex-start'}}>
            <input type="checkbox" checked={selected} disabled={locked||(!selected&&batchSelection.length>=5)}
              onChange={event=>setBatchSelection(items=>event.target.checked?[...items,d]:items.filter(item=>item.id!==d.id))}/>
            <span>{d.title} (v{d.revision})</span></label>;})}
        </fieldset>
        {batchStale&&<p role="alert">An exact selected version is no longer current. Clear and explicitly review the current list before submitting.</p>}
        <button type="button" style={buttonStyles.secondary} disabled={locked||!batchSelection.length} onClick={()=>setBatchSelection([])}>Clear selected records</button>
        <label style={field}>Batch preparation officer<select name="batchOfficer" required defaultValue="" disabled={locked}>
          <option value="">Select an eligible officer</option>{overview.officers.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label style={field}>Shared internal preparation purpose<textarea name="batchPurpose" required minLength={10} maxLength={600} rows={3} disabled={locked}/></label>
        <button style={buttonStyles.primary} disabled={locked||batchStale||batchSelection.length<2||!overview.officers.length}>Open exact private preparation requests</button>
      </form>
    </details>}
    {overview&&<section aria-label="My assigned preparation queue" style={card}>
      <h3>My assigned preparation queue</h3>
      <p>These are internal preparation steps. Nothing is sent or released.</p>
      {!overview.preparationQueue?.length&&<p>No currently actionable records requests are assigned to you.</p>}
      {(['working','open'] as const).map(state=>{
        const rows=overview.preparationQueue?.filter(row=>row.state===state)??[];
        return rows.length>0&&<div key={state}><h4>{state==='working'?'Continue preparation':'Ready to prepare'}</h4>
          <ul>{rows.map(row=><li key={row.id} style={wrap}>{row.title} · Requested version {row.requestedRevision}{row.superseded?' (superseded)':''}{row.preparationTarget?' · internal target '+row.preparationTarget.dueOn:''}
           <div><button style={buttonStyles.secondary} type="button" disabled={locked}
            onClick={()=>openAssigned(row)}>Open assigned request: {row.title}</button>
            {row.state==='working'&&<button type="button" style={buttonStyles.secondary} disabled={locked||(!closureSelection.some(d=>d.request.id===row.id)&&closureSelection.length>=5)} onClick={()=>reviewClosure(row)}>{closureSelection.some(d=>d.request.id===row.id)?'Remove from preparation cohort':'Review for preparation cohort'}: {row.title}</button>}</div>
          </li>)}</ul>
        </div>;
      })}
      {overview.queueWithheld&&<p>At least one assigned request was withheld because its exact indexed source could not be verified.</p>}
      {overview.moreAssigned&&<p>Showing at most 100 assigned requests.</p>}
    </section>}
    {overview&&<PropertyPolicyPreparationStart tenantId={tenantId} queue={overview.preparationQueue??[]} disabled={locked} onChanged={()=>void run(signal=>load(signal))}/>}
    {pendingClosure&&<section aria-label="Unconfirmed internal preparation cohort" style={card}><p>Retained original preparation decisions. Check without another closure or retry the exact group.</p><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>closeCohort(pendingClosure,true)}>Check saved preparation cohort</button><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>closeCohort(pendingClosure)}>Retry exact preparation cohort</button></section>}
    {!pendingClosure&&closureSelection.length>0&&<form aria-label="Close separately prepared internal records" style={card} onSubmit={event=>{event.preventDefault();const fields=new FormData(event.currentTarget);if(closureSelection.length<2||fields.get('allPrepared')!=='on'||closureSelection.some(d=>fields.get('verified-'+d.request.id)!=='on'))return;
      closeCohort({eachPreparationConfirmed:true,entries:closureSelection.map(d=>({requestId:d.request.id,eventId:crypto.randomUUID(),expectedVersion:d.request.version,documentDigest:d.request.requestedDigest,note:String(fields.get('note-'+d.request.id)??'').trim(),responseRef:String(fields.get('ref-'+d.request.id)??'').trim()}))});}}>
      <h3>Finish separately prepared internal records ({closureSelection.length})</h3><p>Confirm each actual preparation against its frozen source; this records internal references only, not release authority.</p>
      {closureSelection.map(d=><fieldset key={d.request.id} style={{...field,gridTemplateColumns:'minmax(0,1fr)',margin:0,border:'1px solid #64748b',padding:8,overflowWrap:'anywhere'}}><legend>{d.document.title}</legend><p style={wrap}>Revision {d.document.revision} / {d.document.sourceRef}</p><p style={wrap}>{d.request.purpose}</p><p style={wrap}>{d.document.note}</p>
        <label style={field}>Separate preparation note<textarea name={'note-'+d.request.id} required minLength={5} maxLength={600} disabled={locked} style={{maxWidth:'100%',boxSizing:'border-box',minWidth:0}}/></label>
        <label style={field}>Separate prepared internal reference<input name={'ref-'+d.request.id} required minLength={4} maxLength={100} disabled={locked} style={{maxWidth:'100%',boxSizing:'border-box',minWidth:0}}/></label>
        <label><input name={'verified-'+d.request.id} type="checkbox" required disabled={locked}/> I independently prepared and checked this exact source.</label>
        <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>setClosureSelection(prev=>prev.filter(row=>row.request.id!==d.request.id))}>Remove this preparation</button></fieldset>)}
      <label><input name="allPrepared" type="checkbox" required disabled={locked}/> All selected internal preparations are complete.</label>
      <button style={buttonStyles.primary} disabled={locked||closureSelection.length<2}>Close selected internal preparations</button>
    </form>}
    {withdrawable.length>=2&&<PropertyPolicyPreparationTargetBatch tenantId={tenantId} requests={withdrawable.map(r=>({...r,title:overview?.documents.find(d=>d.id===r.documentId)?.title??'Exact request'}))} disabled={locked} onChanged={()=>void run(signal=>load(signal))}/>}
    {!!withdrawable.length&&<section aria-label="Withdraw my pending requests" style={card}>
      <h3>Withdraw my pending requests</h3>
      <p>Withdrawal ends the assigned officer’s access to the request. It preserves the history and leaves the indexed record unchanged.</p>
      {withdrawable.map(row=><details key={row.id+':'+row.version}>
        <summary style={wrap}>{overview?.documents.find(doc=>doc.id===row.documentId)?.title??'Request '+row.id.slice(-6)} · v{row.requestedRevision} · {statuses[row.state]}</summary>
        <form style={field} onSubmit={event=>withdraw(event,row)}>
          <label style={field}>Withdrawal reason<textarea name="note" rows={3} minLength={5} maxLength={600} required disabled={locked}/></label>
          <button type="submit" style={buttonStyles.secondary} disabled={locked}>Withdraw and end request access</button>
        </form>
      </details>)}
    </section>}
    <label style={field}>Open my internal request<select style={{width:'100%',minWidth:0}} value={detail?.request.id??''} disabled={locked}
      onChange={e=>chooseRequest(e.target.value)}>
      <option value="">Select a request</option>{overview?.requests.map(item=><option value={item.id} key={item.id}>
        {overview.documents.find(d=>d.id===item.documentId)?.title??item.id} · v{item.requestedRevision} · {statuses[item.state]}
      </option>)}
    </select></label>
    {!!packetSelection.length&&<section style={card} aria-label="Private board preparation index">
      <h3>Assemble redacted board preparation index</h3>
      <p>Choose two to five different documents from your closed requests. This verifies the exact internal preparation evidence, not the actual documents, financial statements, delivery or legal records.</p>
      {packetSelection.map(d=><div key={d.request.id} style={field}><span style={wrap}>{d.document.title} · revision {d.document.revision} · closed {d.events.find(e=>e.state==='closed')?.occurredAt}</span>
        <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>setPacketSelection(p=>p.filter(x=>x.request.id!==d.request.id))}>Remove from index</button></div>)}
      <button type="button" style={buttonStyles.primary} disabled={locked||packetSelection.length<2} onClick={downloadBoardPacket}>Verify and download {packetSelection.length}-record index</button>
    </section>}
    {drafting&&<form style={card} key={drafting+String(latest?.revision??'')} onSubmit={write}>
      {drafting==='new'&&<label style={field}>Record title<input name="title" required minLength={4} maxLength={120} disabled={locked}/></label>}
      <label style={field}>Internal source reference<input name="source" required minLength={4} maxLength={100} disabled={locked}/></label>
      <label style={field}>{drafting==='new'?'Index note':'Supersession reason'}<textarea name="note" rows={3} required
        minLength={8} maxLength={300} disabled={locked}/></label>
      <button style={buttonStyles.primary} disabled={locked}>Save immutable indexed version</button>
    </form>}
    {latest&&version&&!drafting&&<section aria-label="Selected policy version" style={card}>
      <h3 style={wrap}>{latest.title}</h3>
      <label style={field}>Policy version<select disabled={locked} value={selectedVersion} onChange={e=>setSelectedVersion(e.target.value)}>
        {doc?.versions.map(v=><option value={v.revision} key={v.revision}>Version {v.revision}{v.revision===latest.revision?' (current)':' (superseded)'}</option>)}
      </select></label>
      <p style={wrap}>Source reference: {version.sourceRef}</p><p style={wrap}>{version.note}</p><p style={wrap}>Version digest: {version.digest}</p>
      {doc?.canSupersede&&<button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>setDrafting('supersede')}>Index a superseding version</button>}
      <form style={field} key={version.revision} onSubmit={start}>
        <label style={field}>Internal records officer<select name="officer" required defaultValue="" disabled={locked}>
          <option value="">Select an eligible officer</option>{overview?.officers.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label style={field}>Request purpose<textarea name="purpose" required minLength={10} maxLength={600} rows={3} disabled={locked}/></label>
        <button style={buttonStyles.primary} disabled={locked||!overview?.officers.length}>Open request for this exact version</button>
      </form>
    </section>}
    {detail&&<section aria-label="Internal request timeline" tabIndex={-1} ref={detailAnchor} style={card}>
      <h3 style={wrap}>{detail.document.title} · Requested version {detail.request.requestedRevision}</h3>
      <p>Status: {statuses[detail.request.state]}</p>
      <PropertyPrivateEvidence key={detail.request.id+':'+detail.request.version} tenantId={tenantId} kind="records_document" sourceId={detail.request.id}/>
      {detail.preparationTarget&&<p>Internal preparation target: {detail.preparationTarget.dueOn} (not a release or legal deadline)</p>}
      {detail.canWithdraw&&<PropertyPolicyPreparationTarget key={detail.request.id+':'+detail.request.version+':'+(detail.preparationTarget?.sequence??0)} tenantId={tenantId} source={detail.request} target={detail.preparationTarget} disabled={locked} onChanged={()=>void run(async signal=>{const current=await request<Detail>(tenantId,'/requests/'+detail.request.id,signal);if(!signal.aborted)setDetail(current);await load(signal);})}/>}

      {detail.requestedVersionSuperseded&&<p>The current index has a newer version. This request stays on its exact original version.</p>}
      <p style={wrap}>Original source reference: {detail.document.sourceRef}</p><p style={wrap}>{detail.request.purpose}</p>
      {!!detail.events.length&&<ol style={{paddingInlineStart:20}}>{detail.events.map(event=><li style={wrap} key={event.id}>
        {statuses[event.state]} · {event.note}{event.responseRef&&' · Prepared reference: '+event.responseRef}
      </li>)}</ol>}
      {detail.canStart&&stateForm('working','Start preparation')}
      {detail.canClose&&stateForm('closed','Record internal closure')}
      {detail.canWithdraw&&stateForm('withdrawn','Withdraw my request')}
      {(detail.canWithdraw||detail.canRecallPrepared)&&detail.replacementSource&&<form style={field} onSubmit={replaceSource} aria-label="Replace superseded preparation source">
        <h3>{detail.request.state==='closed'?'Recall and prepare the latest policy version':'Replace with the latest policy version'}</h3>{detail.request.state==='closed'&&<p>Retain the original closure but recall its request access. The same eligible officer must prepare the new revision from the beginning.</p>}<p>Old frozen version {detail.request.requestedRevision}; latest version {detail.replacementSource.revision}. Review the revised reference below. The old request is withdrawn, its history retained, and the same officer receives a new exact request. No document release.</p>
        <p style={wrap}>Latest internal reference: {detail.replacementSource.sourceRef}</p><p style={wrap}>{detail.replacementSource.note}</p><p style={wrap}>Latest digest: {detail.replacementSource.digest}</p>
        <label style={field}>Reason to replace superseded request<textarea name="reason" minLength={8} maxLength={600} required rows={3} disabled={locked}/></label>
        <label><input type="checkbox" name="confirm" required disabled={locked}/> I reviewed the latest exact policy version and authorize a replacement preparation request only.</label><button style={buttonStyles.primary} disabled={locked}>{detail.request.state==='closed'?'Recall and assign latest preparation':'Replace superseded preparation request'}</button>
      </form>}
      {detail.canWithdraw&&detail.transferCurrentOfficerId!==undefined&&<form style={field} onSubmit={transferRequest}>
        <h3>Transfer internal preparation</h3>
        <p>Withdraw this request and open a separate request for the same frozen version and purpose, assigned to another eligible officer. The old officer loses this request; its history is retained.</p>
        <label style={field}>Replacement preparation officer<select name="officer" required defaultValue="" disabled={locked}>
          <option value="">Select another eligible officer</option>{overview?.officers.filter(person=>person.id!==detail.transferCurrentOfficerId).map(person=><option key={person.id} value={person.id}>{person.name}</option>)}
        </select></label>
        <label style={field}>Transfer reason<textarea name="reason" minLength={8} maxLength={600} rows={3} required disabled={locked}/></label>
        <label><input type="checkbox" name="confirm" required disabled={locked}/> I authorize transfer of this exact private preparation request, not release of a document.</label>
        <button style={buttonStyles.primary} disabled={locked||!overview?.officers.some(person=>person.id!==detail.transferCurrentOfficerId)}>Transfer exact preparation request</button>
      </form>}
      {detail.canRecallPrepared&&detail.request.state==='closed'&&<form style={field} onSubmit={recallPrepared}>
        <h3>Recall prepared request access</h3>
        <p>The original closure stays in your history. The assigned officer loses this request and its preparation receipt. This cannot recall copies already downloaded, or change the shared manager policy index.</p>
        <label style={field}>Recall reason<textarea name="reason" minLength={8} maxLength={600} rows={3} required disabled={locked}/></label>
        <label><input type="checkbox" name="confirm" required disabled={locked}/> I authorize recall of this exact internally prepared request, not an external document.</label>
        <button style={buttonStyles.primary} disabled={locked}>Recall prepared request</button>
      </form>}
      {detail.canRecallPrepared&&detail.request.state==='closed'&&detail.transferCurrentOfficerId!==undefined&&<form style={field} onSubmit={reprepare} aria-label="Recall and request fresh internal preparation">
        <h3>Recall and request fresh preparation</h3><p>Recall this internally closed preparation and atomically open a new request for the same exact document and purpose. The original receipt/history stays retained; another current officer must independently prepare the replacement. No external copies or delivery are affected.</p>
        <label style={field}>Fresh preparation officer<select name="officer" required defaultValue="" disabled={locked}><option value="">Select another eligible officer</option>{overview?.officers.filter(o=>o.id!==detail.transferCurrentOfficerId).map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select></label>
        <label style={field}>Reason for fresh internal preparation<textarea name="reason" minLength={8} maxLength={600} rows={3} required disabled={locked}/></label><label><input type="checkbox" name="confirm" required disabled={locked}/> I authorize recall and a fresh internal preparation only, not release of a document.</label>
        <button style={buttonStyles.primary} disabled={locked||!overview?.officers.some(o=>o.id!==detail.transferCurrentOfficerId)}>Recall and assign fresh preparation</button>
      </form>}
      {detail.canRecallPrepared&&detail.request.state==='closed'&&detail.events.filter(e=>e.state==='closed').length===1&&
        <button type="button" style={buttonStyles.secondary} disabled={locked||packetSelection.length>=5||packetSelection.some(d=>d.document.id===detail.document.id)} onClick={()=>setPacketSelection(p=>[...p,detail])}>Add exact preparation to private board index</button>}
      {detail.canDownloadRecallReceipt&&<button type="button" style={buttonStyles.secondary} disabled={locked} onClick={downloadRecallReceipt}>Download redacted recall receipt</button>}
      {detail.request.state==='closed'&&detail.events.filter(event=>event.state==='closed').length===1&&
        <div><button type="button" style={buttonStyles.secondary} disabled={locked}
          onClick={downloadPreparationReceipt}>Download redacted preparation receipt</button></div>}
      <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>chooseRequest(detail.request.id)}>Reload request status</button>
    </section>}
  </section>;
}
