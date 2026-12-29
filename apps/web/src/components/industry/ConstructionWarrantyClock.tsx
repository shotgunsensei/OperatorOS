'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {ConstructionClockCallback} from './ConstructionClockCallback';
import {buttonStyles,space} from '@/lib/design-tokens';
type Term={id:string;version:number;title:string;provider:string;reference:string;terms:string;startsOn:string;endsOn:string};
type Asset={id:string;edition:number;assetTag:string;equipment:string;reference:string;startsOn:string;endsOn:string;sourceId:string;sourceSha256:string;editionSha256:string};
type Event={id:string;kind:'handoff'|'installation';title:string;date:string;version:number;reference:string;trade?:string;workArea?:string;entrySha256?:string};
type Source={packet:{id:string;digest:string;serial:number;attestedAt:string};handoff:{id:string;digest:string;version:number;reviewedAt:string};events:Event[]};
type Choice={termId:string;expectedTermVersion:number;targetKind:'trade'|'asset';assetEditionId:string|null;packetId:string;packetDigest:string;eventId:string;note:string};
type Review={projectId:string;target:{kind:'trade'|'asset';key:string;label:string;asset:Asset|null};term:Term;source:{packet:Source['packet'];handoff:Source['handoff']};event:Event;startsOn:string;endsOn:string;previousId:string|null;previousSha256:string|null;note:string;statement:string;sha256:string};
type Receipt={id:string;requestId:string;recordedAt:string;receiptSha256:string;review:Review};
type Report={terms:Term[];assets:Asset[];source:Source|null;sourceStatus:string;activations:Receipt[]};
type Command={choice:Choice;requestId:string;expectedSha256:string;confirmedInternalClock:true};
const sha=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const day=(s:unknown)=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
function validReview(r:Review,projectId:string){return r?.projectId===projectId&&sha(r.sha256)&&['trade','asset'].includes(r.target?.kind)&&typeof r.target.key==='string'&&typeof r.target.label==='string'&&r.term?.startsOn===r.startsOn&&r.term.endsOn===r.endsOn&&day(r.startsOn)&&day(r.endsOn)&&r.endsOn>=r.startsOn&&r.event?.date===r.startsOn&&['handoff','installation'].includes(r.event.kind)&&r.source?.handoff?.digest===r.source?.packet?.digest&&sha(r.source.packet.digest)&&typeof r.source.handoff.id==='string';}
function validReceipt(r:Receipt,projectId:string){return r&&typeof r.id==='string'&&typeof r.requestId==='string'&&sha(r.receiptSha256)&&validReview(r.review,projectId);}
export function ConstructionWarrantyClock({tenantId,projectId,canWrite,openClaim}:{tenantId:string;projectId:string;canWrite:boolean;openClaim?:(id:string)=>void}){
 const [opened,setOpened]=useState(false),[report,setReport]=useState<Report>(),[kind,setKind]=useState<'trade'|'asset'>('trade'),[termId,setTermId]=useState(''),[assetId,setAssetId]=useState(''),[eventId,setEventId]=useState(''),[note,setNote]=useState('');
 const [review,setReview]=useState<Review>(),[receipt,setReceipt]=useState<Receipt>(),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<Command>(),[working,setWorking]=useState(false),[error,setError]=useState('');
 const [queue,setQueue]=useState<Review[]>([]),[batchConfirmed,setBatchConfirmed]=useState(false),[batchPending,setBatchPending]=useState<Command[]>(),[batchNotice,setBatchNotice]=useState('');
 const flight=useRef<AbortController>(),busy=useRef(false);
 const path='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/warranty-clock';
 const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
 const selectStyle={display:'block',width:'100%',maxWidth:'100%',minWidth:0,boxSizing:'border-box' as const,minHeight:44};
 async function api(suffix='',init:RequestInit={}){if(getActiveTenantId()!==tenantId)throw Error('Organization changed. Reopen the job.');const r=await fetch(path+suffix,{...init,cache:'no-store',credentials:'same-origin',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'}});const data=await r.json();if(getActiveTenantId()!==tenantId)throw Error('Organization changed. Reopen the job.');if(!r.ok)throw Error(typeof data.error==='string'?data.error:'Could not verify warranty clock.');return data;}
 async function read(signal:AbortSignal){const data=await api('',{signal}) as Report;if(!Array.isArray(data?.terms)||!Array.isArray(data.assets)||!Array.isArray(data.activations)||data.activations.some(r=>!validReceipt(r,projectId))||typeof data.sourceStatus!=='string'||(data.source&&(!sha(data.source.packet?.digest)||data.source.handoff?.digest!==data.source.packet.digest||!Array.isArray(data.source.events))))throw Error('The current coverage records could not be verified.');return data;}
 async function run(fn:(signal:AbortSignal)=>Promise<void>){if(busy.current)return;const c=new AbortController();flight.current=c;busy.current=true;setWorking(true);setError('');try{await fn(c.signal);}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Could not confirm warranty clock.');}finally{if(flight.current===c){flight.current=undefined;busy.current=false;setWorking(false);}}}
 function clear(){setReview(undefined);setReceipt(undefined);setConfirmed(false);setError('');}
 function load(){void run(async signal=>{const result=await read(signal);if(!signal.aborted)setReport(result);});}
 useEffect(()=>{if(!opened)return;load();return()=>{flight.current?.abort();flight.current=undefined;busy.current=false;}; // eslint-disable-next-line react-hooks/exhaustive-deps
 },[opened,path,tenantId]);
 const term=report?.terms.find(t=>t.id===termId),source=report?.source,event=source?.events.find(e=>e.id===eventId);
 const eligibleAssets=report?.assets.filter(a=>source&&term&&a.sourceId===source.packet.id&&a.sourceSha256===source.packet.digest&&a.reference===term.reference&&a.startsOn===term.startsOn&&a.endsOn===term.endsOn)??[];
 const asset=eligibleAssets.find(a=>a.id===assetId);
 const locked=working||!!pending||!!batchPending;
 function build():Choice|undefined{if(!term||!source||!event||event.date!==term.startsOn||(kind==='asset'&&!asset)||note.trim().length<6)return undefined;return {termId:term.id,expectedTermVersion:term.version,targetKind:kind,assetEditionId:kind==='asset'?asset!.id:null,packetId:source.packet.id,packetDigest:source.packet.digest,eventId:event.id,note:note.trim()};}
 function compare(){const choice=build();if(!choice)return;clear();void run(async signal=>{const result=await api('/review',{signal,method:'POST',body:JSON.stringify(choice)});const r=result.review as Review;
 if(!validReview(r,projectId)||r.target.kind!==choice.targetKind||(r.target.asset?.id??null)!==choice.assetEditionId||r.term.id!==choice.termId||r.term.version!==choice.expectedTermVersion||r.source.packet.id!==choice.packetId||r.source.packet.digest!==choice.packetDigest||r.event.id!==choice.eventId||r.note!==choice.note)throw Error('The exact reviewed warranty clock did not match the selected records.');if(!signal.aborted)setReview(r);});}
 function activate(){if(!review||!confirmed||!canWrite)return;const basis=review;const choice:Choice={termId:basis.term.id,expectedTermVersion:basis.term.version,targetKind:basis.target.kind,assetEditionId:basis.target.asset?.id??null,packetId:basis.source.packet.id,packetDigest:basis.source.packet.digest,eventId:basis.event.id,note:basis.note};
 const c=pending??{choice,requestId:crypto.randomUUID(),expectedSha256:basis.sha256,confirmedInternalClock:true as const};setPending(c);
 void run(async signal=>{const exact=(r:Receipt)=>validReceipt(r,projectId)&&r.requestId===c.requestId&&JSON.stringify(r.review)===JSON.stringify(basis);let saved:Receipt|undefined;
 try{const result=await api('',{signal,method:'POST',body:JSON.stringify(c)});if(exact(result.receipt))saved=result.receipt;}catch{/* Resolve the exact request from authorized history without repeating a write. */}
 const result=await read(signal);if(signal.aborted)return;const retained=result.activations.find(exact);
 if(!retained||(saved&&saved.id!==retained.id))throw Error('The activation is not confirmed. Retry the exact request or reload the current sources before reviewing again.');
 setReport(result);setReceipt(retained);setPending(undefined);setReview(undefined);setConfirmed(false);setNote('');});}
 function addReview(){if(!review||!confirmed||!canWrite||queue.length>=10||queue.some(q=>q.target.key===review.target.key)||locked)return;
  setQueue(old=>[...old,review]);setBatchConfirmed(false);setBatchNotice('');setReview(undefined);setConfirmed(false);setNote('');
 }
 function activateGroup(){if(queue.length<2||!canWrite||(!batchConfirmed&&!batchPending))return;const basis=queue;
  const commands=batchPending??basis.map(r=>({choice:{termId:r.term.id,expectedTermVersion:r.term.version,targetKind:r.target.kind,assetEditionId:r.target.asset?.id??null,packetId:r.source.packet.id,packetDigest:r.source.packet.digest,eventId:r.event.id,note:r.note},requestId:crypto.randomUUID(),expectedSha256:r.sha256,confirmedInternalClock:true as const}));
  setBatchPending(commands);void run(async signal=>{
   const exact=(r:Receipt,i:number)=>validReceipt(r,projectId)&&r.requestId===commands[i].requestId&&JSON.stringify(r.review)===JSON.stringify(basis[i]);
   let saved:Receipt[]|undefined;
   try{const result=await api('/batch',{signal,method:'POST',body:JSON.stringify({confirmedInternalClock:true,items:commands.map(c=>({choice:c.choice,requestId:c.requestId,expectedSha256:c.expectedSha256}))})});
    if(Array.isArray(result.receipts)&&result.receipts.length===commands.length&&result.receipts.every(exact))saved=result.receipts;
   }catch{/* Confirm from current authorized history without another write. */}
   const result=await read(signal);if(signal.aborted)return;
   const retained=commands.map((_c,i)=>result.activations.find(r=>exact(r,i)));
   if(retained.some((r,i)=>!r||(saved&&saved[i].id!==r.id)))throw Error('The complete activation group is not confirmed. Retry the exact group only.');
   setReport(result);setQueue([]);setBatchPending(undefined);setBatchConfirmed(false);setReview(undefined);setConfirmed(false);setNote('');
   setBatchNotice('Recorded '+retained.length+' exact internal coverage clocks. Actual written dates and original event references retained.');
  });
 }
 function close(){setQueue([]);setBatchPending(undefined);setBatchConfirmed(false);setBatchNotice('');setOpened(false);setReport(undefined);setTermId('');setAssetId('');setEventId('');setNote('');setPending(undefined);setWorking(false);clear();}
 return <section aria-label="Warranty coverage clock" style={{display:'grid',gridTemplateColumns:'minmax(0,1fr)',gap:space.sm,minWidth:0,overflowWrap:'anywhere'}}>
 <button type="button" style={button} disabled={working||!!batchPending} aria-expanded={opened} onClick={()=>opened?close():setOpened(true)}>{opened?'Close coverage clocks':'Activate a typed warranty coverage clock'}</button>
 {opened&&<><p>Link a written term to a named trade or current equipment edition, then verify its actual start date against independent internal handoff review or recorded completed installation. The written expiry is retained, not inferred; no claim is automatically covered.</p>
 {working&&<p role="status">Checking exact written terms and accepted internal handoff.</p>}{error&&<p role="alert">{error}</p>}
 <button type="button" style={button} disabled={working||!!batchPending} onClick={()=>{setQueue([]);setBatchConfirmed(false);setPending(undefined);clear();load();}}>Reload written terms and handoff</button>
 {report&&<><p>{report.sourceStatus}</p>{!source&&<p>Complete the current closeout packet and have a different manager record its internal handoff review in Closeout first.</p>}
 {source&&canWrite&&<><p>Current attested packet V{source.packet.serial}; independent review {source.handoff.reviewedAt.slice(0,10)}.</p>
 <label>Coverage target <select style={selectStyle} value={kind} disabled={locked} onChange={e=>{setKind(e.target.value as 'trade'|'asset');setAssetId('');clear();}}><option value="trade">Trade / system named in written term</option><option value="asset">Exact equipment asset edition</option></select></label>
 <label>Written coverage term <select style={selectStyle} value={termId} disabled={locked} onChange={e=>{setTermId(e.target.value);setAssetId('');clear();}}><option value="">Select saved written term</option>{report.terms.map(t=><option key={t.id} value={t.id}>{t.title} · {t.reference} · {t.startsOn} to {t.endsOn}</option>)}</select></label>
 {!report.terms.length&&<p>Add the actual written dates and terms in the Coverage register before activating.</p>}
 {kind==='asset'&&<><label>Matching equipment edition <select style={selectStyle} value={assetId} disabled={locked} onChange={e=>{setAssetId(e.target.value);clear();}}><option value="">Select current matching asset</option>{eligibleAssets.map(a=><option key={a.id} value={a.id}>{a.assetTag} · {a.equipment} · Edition {a.edition}</option>)}</select></label>{term&&!eligibleAssets.length&&<p>No current asset edition matches this exact written reference, dates and handoff. Record corrected evidence in Equipment warranty register first.</p>}</>}
 <label>Documented clock-start event <select style={selectStyle} value={eventId} disabled={locked} onChange={e=>{setEventId(e.target.value);clear();}}><option value="">Select actual recorded event</option>{source.events.map(e=><option key={e.id} value={e.id}>{e.kind==='handoff'?'Internal handoff review':'Completed installation'} · {e.title} · {e.date}</option>)}</select></label>
 {term&&event&&term.startsOn!==event.date&&<p role="status">The written start ({term.startsOn}) does not match the actual recorded event ({event.date}). Select the correct documented event or record a corrected written term.</p>}
 <label>Evidence linking this event to the trade or asset<textarea maxLength={750} value={note} disabled={locked} onChange={e=>{setNote(e.target.value);clear();}} style={{width:'100%',boxSizing:'border-box'}}/></label>
 <button type="button" style={button} disabled={locked||!build()} onClick={compare}>Review exact warranty clock</button>
 {review&&<section aria-label="Exact reviewed coverage clock"><h4>{review.target.label}</h4><p>{review.term.provider} · {review.term.reference}</p><p>{review.term.terms}</p><p>Actual recorded start: {review.startsOn} · Written expiry: {review.endsOn}</p><p>{review.event.title} · Packet V{review.source.packet.serial} · {review.event.kind==='installation'?review.event.reference:'Independent review recorded'}.</p>
 {review.previousId&&<p>This creates a successor activation; the earlier recorded clock remains in history.</p>}<p>{review.statement}</p>
 <label><input type="checkbox" checked={confirmed} disabled={locked} onChange={e=>setConfirmed(e.target.checked)}/> I verified the actual event, written dates and target relationship. This is an internal clock, not a coverage or customer acceptance decision.</label>
 <button type="button" style={buttonStyles.primary} disabled={!confirmed||working||!!batchPending||queue.length>0} onClick={activate}>{pending?'Retry exact activation':'Activate reviewed warranty clock'}</button>
 <button type="button" style={button} disabled={!confirmed||locked||queue.length>=10||queue.some(q=>q.target.key===review.target.key)} onClick={addReview}>Add exact clock to activation group</button></section>}
 {queue.length>0&&<section aria-label="Reviewed warranty activation group" style={{display:'grid',gap:space.sm,minWidth:0}}><h4>Reviewed warranty activation group</h4>
  {queue.map(r=><article key={r.target.key}><strong>{r.target.label}</strong><p>{r.startsOn} through {r.endsOn}; {r.term.reference}; {r.event.title} / {r.event.date}</p>
   <button type="button" style={button} disabled={locked} onClick={()=>{setQueue(old=>old.filter(q=>q.target.key!==r.target.key));setBatchConfirmed(false);}}>Remove {r.target.label}</button></article>)}
  <label><input type="checkbox" checked={batchConfirmed} disabled={locked} onChange={e=>setBatchConfirmed(e.target.checked)}/> I confirm every exact written term and event in this group only as internal coverage clocks.</label>
  <button type="button" style={buttonStyles.primary} disabled={working||queue.length<2||(!batchConfirmed&&!batchPending)} onClick={activateGroup}>{batchPending?'Recover exact warranty activation group':'Activate reviewed warranty group'}</button>
 </section>}
 {batchNotice&&<p role="status">{batchNotice}</p>}
 </>}
 {receipt&&<p role="status">Recorded {receipt.review.target.label} coverage clock from {receipt.review.startsOn} through {receipt.review.endsOn}. Exact historical activation retained.</p>}
 {canWrite&&source&&report.activations.some(r=>r.review.source.packet.id===source.packet.id)&&<ConstructionClockCallback key={'callback-clock:'+tenantId+':'+projectId+':'+source.packet.id} tenantId={tenantId} projectId={projectId}
  clocks={report.activations.filter(r=>r.review.source.packet.id===source.packet.id&&!report.activations.some(other=>other.review.previousId===r.id))} openClaim={id=>openClaim?.(id)}/>}
 {report.activations.length>0&&<details><summary>Recorded coverage clock history ({report.activations.length})</summary><ul>{report.activations.map(r=>{const prior=report.activations.some(other=>other.review.previousId===r.id);return <li key={r.id}><strong>{r.review.target.label}</strong> · {prior?'Earlier activation':'Latest recorded activation'}<br/>{r.review.startsOn} through {r.review.endsOn} · {r.review.term.reference} · Handoff V{r.review.source.packet.serial}<br/>{r.review.note}{!prior&&source?.packet.id!==r.review.source.packet.id&&<p>Handoff is no longer the current verified source; recorded dates remain unchanged.</p>}</li>;})}</ul></details>}
 </>}
 </>}
 </section>;
}
