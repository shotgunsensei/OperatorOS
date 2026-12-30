'use client';

import { useCallback,useEffect,useRef,useState,type FormEvent } from 'react';
import { foodRegisterApi as api,getActiveTenantId } from '@/lib/auth';
import { buttonStyles,cardStyle,semantic } from '@/lib/design-tokens';
import FoodTruckPickupStaffQueue from './FoodTruckPickupStaffQueue';
import FoodTruckPickupAdmissionRecovery from './FoodTruckPickupAdmissionRecovery';
import {pickupCode,pickupCodePattern as codePattern,confirmsPickupDisposition,readPickupDispositionMarker,
  retainPickupDispositionMarker,clearPickupDispositionMarker,verifyPickupDisposition,type PickupDispositionMarker} from './food-pickup-handoff';

type Terminal='collected'|'dismissed';
const field={boxSizing:'border-box',width:'100%',minHeight:44,border:'1px solid '+semantic.border,
  borderRadius:6,background:semantic.bg,color:semantic.text,padding:8} as const;
const button={...buttonStyles.secondary,minHeight:46} as const;
const message=(error:unknown)=>typeof error==='object'&&error!==null&&'error' in error&&typeof error.error==='string'
  ?error.error:error instanceof Error?error.message:'Could not confirm the order. Please retry.';
const statusCode=(error:unknown)=>typeof error==='object'&&error!==null&&'code' in error?String(error.code):'';
const refused=new Set(['REGISTER_PICKUP_NOT_FOUND','REGISTER_PICKUP_NOT_READY','REGISTER_PICKUP_BOARD_FULL',
  'REGISTER_PICKUP_CONFLICT','REGISTER_INVALID_PICKUP','TENANT_MODULE_WRITE_ACCESS_REQUIRED','TENANT_WRITE_ACCESS_REQUIRED']);

function setupScreen(screen:Window) {
  const doc=screen.document;
  // The popup is a staff-owned display, not a destination guests can open.
  // No state is stored, no styles or media are loaded, and no links exist.
  screen.opener=null;
  doc.documentElement.lang='en';
  doc.title='Orders ready for pickup';
  const policy=doc.createElement('meta');
  policy.httpEquiv='Content-Security-Policy';
  policy.content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
  const style=doc.createElement('style');
  style.textContent=`
    body{color:#f8fafc;background:#101820;font:600 clamp(22px,4vw,60px)/1.2 system-ui,sans-serif;margin:0;padding:5vw}
    h1{font-size:clamp(30px,6vw,100px);margin:0 0 1em}
    .codes{display:grid;list-style:none;padding:0;grid-template-columns:repeat(auto-fit,minmax(min(8ch,100%),1fr));
      gap:.3em;animation:expire 12s steps(1,end) forwards;font-variant-numeric:tabular-nums}
    .codes li{padding:.4em;text-align:center;color:#102317;background:#c4f2cc;border-radius:.2em;letter-spacing:.08em}
    .blank{color:#cbd5e1}.codes:not(:empty)+.blank{animation:show 12s steps(1,end) forwards}
    @keyframes expire{to{display:none;visibility:hidden}}
    @keyframes show{from{visibility:hidden}to{visibility:visible}}
  `;
  doc.head.append(policy,style);
  const heading=doc.createElement('h1');heading.textContent='Orders ready for pickup';
  const content=doc.createElement('div');
  doc.body.replaceChildren(heading,content);
  return (codes:string[]|null)=>{
    if(screen.closed)return;
    const list=doc.createElement('ul');list.className='codes';
    const placeholder=doc.createElement('p');placeholder.className='blank';
    for(const code of codes??[]){
      if(!codePattern.test(code))continue;
      const item=doc.createElement('li');item.textContent=code;list.append(item);
    }
    placeholder.textContent=codes?.length
      ?'Display paused. Please check with staff.'
      :codes?'No orders ready right now.':'Display paused. Please check with staff.';
    content.replaceChildren(list,placeholder);
  };
}

/** Same server-gated pickup station as the manual desk; never admits until staff asks. */
type PaidPickupScope={tenant:string;station:string;receiptId:string};
export function FoodTruckPaidPickupHandoff(scope:PaidPickupScope) {
  return <PaidPickupHandoff key={JSON.stringify([scope.tenant,scope.station,scope.receiptId])} {...scope}/>;
}
function PaidPickupHandoff({tenant,station,receiptId}:PaidPickupScope) {
  const [pickupCode,setPickupCode]=useState('');
  const [problem,setProblem]=useState('');
  const [retry,setRetry]=useState(false);
  const [busy,setBusy]=useState(false);
  const active=useRef<AbortController|null>(null);
  const [offline,setOffline]=useState(false);
  useEffect(()=>{
    function lost(){
      active.current?.abort();active.current=null;
      setOffline(true);setPickupCode('');setProblem('');setBusy(false);setRetry(true);
    }
    const restored=()=>{setOffline(false);};
    if(!navigator.onLine)lost();
    window.addEventListener('offline',lost);window.addEventListener('online',restored);
    return ()=>{
      active.current?.abort();active.current=null;
      window.removeEventListener('offline',lost);window.removeEventListener('online',restored);
    };
  },[]);
  useEffect(()=>{
    if(!pickupCode)return;
    const timer=setTimeout(()=>setPickupCode(''),20000);
    return ()=>clearTimeout(timer);
  },[pickupCode]);
  async function add(){
    if(active.current||offline||!navigator.onLine)return;
    const controller=new AbortController();
    active.current=controller;setBusy(true);setPickupCode('');setProblem('');setRetry(false);
    try{
      const result=await api.admitCurrentPickup(tenant,station,receiptId,controller.signal);
      if(controller.signal.aborted)return;
      if(!codePattern.test(result.code))throw new Error('Unexpected pickup code');
      setPickupCode(result.code);
    }catch(error){
      if(controller.signal.aborted)return;
      if(statusCode(error)==='REGISTER_PICKUP_NOT_FOUND'){
        setProblem('This paid pickup is no longer available at this station.');
      }else if(refused.has(statusCode(error))){
        setProblem(message(error));
      }else{
        setRetry(true);setProblem('Could not confirm this pickup. Retry the same receipt. Do not take cash again.');
      }
    }finally{
      if(active.current===controller){
        active.current=null;
        if(!controller.signal.aborted)setBusy(false);
      }
    }
  }
  return <section aria-label="Paid pickup handoff" style={{display:'grid',gap:6,minWidth:0}}>
    <button type="button" style={button} disabled={busy||offline} onClick={()=>void add()}>
      {busy?'Checking paid pickup…':retry?'Retry this paid pickup':pickupCode?'Check pickup code again':'Add this paid pickup'}
    </button>
    {offline&&<p role="status">Offline. The pickup code is not verified.</p>}
    {!offline&&pickupCode&&<p role="status">Give the customer pickup code <strong>{pickupCode}</strong>. It appears on the display only when all prep lanes are ready.</p>}
    {problem&&<p role="alert">{problem}</p>}
  </section>;
}

const statusText={
  preparing:'Still in prep. Check again before handoff.',
  ready:'Ready when checked. This does not record a handoff.',
  collected:'Already collected.',
  dismissed:'Removed without handoff.',
} as const;
const staleAfterMs=12_000;
const pickupKeys='23456789ABCDEFGHJKMNPQRSTUVWXYZ';
function PickupCodePad({code,disabled,change}:{code:string;disabled:boolean;change:(value:string)=>void}){
  const current=code.toUpperCase();
  return <details><summary>Touch code keypad</summary><div role="group" aria-label="Anonymous pickup code touch keys" style={{display:'grid',gap:6,minWidth:0}}>
    <p style={{margin:0}}>Use only the characters on the customer’s six-character pickup code. No customer identity is collected.</p>
    <strong aria-live="polite" style={{fontSize:22,letterSpacing:'.16em'}}>{current||'—'}</strong>
    <div style={{display:'grid',gridTemplateColumns:'repeat(6,minmax(0,1fr))',gap:4}}>
      {[...pickupKeys].map(character=><button key={character} type="button" aria-label={'Enter pickup character '+character} style={{...button,minWidth:0,minHeight:44,padding:4}}
        disabled={disabled||current.length>=6} onClick={()=>{if(!disabled&&current.length<6)change(current+character);}}>{character}</button>)}
    </div>
    <div style={{display:'flex',gap:6,flexWrap:'wrap'}}><button type="button" style={button} disabled={disabled||!current} onClick={()=>change(current.slice(0,-1))}>Remove last pickup character</button>
      <button type="button" style={button} disabled={disabled||!current} onClick={()=>change('')}>Clear pickup code</button></div>
  </div></details>;
}


/** Read only, with an explicit staff shortcut to copy a checked code, never a write or authorization. */
function PickupStatusLookup({tenant,station,onUseReadyCode,canUseReadyCode}:{tenant:string;station:string;onUseReadyCode:(code:string)=>void;canUseReadyCode:boolean}) {
  const [code,setCode]=useState('');
  const [offline,setOffline]=useState(false);
  const [busy,setBusy]=useState(false);
  const [status,setStatus]=useState('');
  const [readyCode,setReadyCode]=useState<string|null>(null);
  const [problem,setProblem]=useState('');
  const active=useRef<AbortController|null>(null);
  const expiry=useRef<ReturnType<typeof setTimeout>|null>(null);

  const cancel=useCallback(()=>{
    active.current?.abort();active.current=null;
    if(expiry.current)clearTimeout(expiry.current);
    expiry.current=null;
  },[]);
  useEffect(()=>{
    function reset(disconnected:boolean){
      cancel();setBusy(false);setStatus('');setReadyCode(null);setProblem('');setOffline(disconnected);
    }
    const lost=()=>reset(true);
    const restored=()=>reset(false);
    const hidden=()=>{if(document.hidden)reset(!navigator.onLine);};
    if(!navigator.onLine)lost();
    window.addEventListener('offline',lost);window.addEventListener('online',restored);
    document.addEventListener('visibilitychange',hidden);
    return ()=>{
      cancel();
      window.removeEventListener('offline',lost);window.removeEventListener('online',restored);
      document.removeEventListener('visibilitychange',hidden);
    };
  },[cancel]);

  async function check(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const exact=pickupCode(code);
    if(!exact||offline||!navigator.onLine||document.hidden||getActiveTenantId()!==tenant||active.current)return;
    cancel();setStatus('');setReadyCode(null);setProblem('');setBusy(true);
    const controller=new AbortController();
    active.current=controller;
    expiry.current=setTimeout(()=>{
      cancel();setBusy(false);setReadyCode(null);setStatus('Status expired. Check again.');
    },staleAfterMs);
    try{
      const result=await api.pickupStatus(tenant,station,exact,controller.signal);
      if(controller.signal.aborted||getActiveTenantId()!==tenant||document.hidden||!navigator.onLine)return;
      if(!Object.hasOwn(statusText,result.state))throw new Error('Unexpected pickup status');
      setStatus(statusText[result.state]);
      if(result.state==='ready')setReadyCode(exact);
    }catch(error){
      if(controller.signal.aborted)return;
      cancel();
      setProblem(statusCode(error)==='REGISTER_PICKUP_NOT_FOUND'
        ?'No current pickup found for this code at this station.'
        :'Could not verify pickup status. Check connectivity or station access.');
      setBusy(false);
    }finally{
      if(active.current===controller){active.current=null;setBusy(false);}
    }
  }
  function changeCode(value:string){cancel();setCode(value.toUpperCase());setBusy(false);setStatus('');setReadyCode(null);setProblem('');}
  return <form aria-label="Check one pickup" onSubmit={check} style={{display:'grid',gap:6,color:semantic.text}}>
    <label>Code to check<input style={field} value={code} required minLength={6} maxLength={6} autoComplete="off"
      autoCapitalize="characters" spellCheck={false} onChange={event=>changeCode(event.target.value)}/></label>
    <PickupCodePad code={code} disabled={offline} change={changeCode}/>
    <button type="submit" style={button} disabled={busy||offline||!codePattern.test(code)}>{busy?'Checking…':'Check status'}</button>
    {(offline||status)&&<p role="status">{offline?'Offline. Pickup status is not verified.':status}</p>}
    {readyCode&&canUseReadyCode&&!offline&&<button type="button" style={button} onClick={()=>{
      if(navigator.onLine&&!document.hidden&&getActiveTenantId()===tenant&&readyCode===pickupCode(code))onUseReadyCode(readyCode);
    }}>Use checked code for handoff</button>}
    {problem&&<p role="alert">{problem}</p>}
  </form>;
}

/** Register renders these controls only for a server-enabled pickup pilot station. */
export default function FoodTruckPickupDisplayPilot(scope:{tenant:string;station:string}) {
  return <PickupDisplay key={JSON.stringify([scope.tenant,scope.station])} {...scope}/>;
}
function PickupDisplay({tenant,station}:{tenant:string;station:string}) {
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const [problem,setProblem]=useState('');
  const [pending,setPending]=useState<PickupDispositionMarker|null>(null);
  const [storageBlocked,setStorageBlocked]=useState(true);
  const [retryAllowed,setRetryAllowed]=useState(false);
  const [handoffCode,setHandoffCode]=useState('');
  const [queueRevision,setQueueRevision]=useState(0);
  const [batchBlocked,setBatchBlocked]=useState(false);
  const [disposition,setDisposition]=useState<Terminal>('collected');
  const [offline,setOffline]=useState(false);
  const handoffField=useRef<HTMLInputElement>(null);
  const [displayOpen,setDisplayOpen]=useState(false);
  const [displayError,setDisplayError]=useState('');
  const lock=useRef(false);
  const mounted=useRef(false);
  const networkEpoch=useRef(0);
  const commandWork=useRef<AbortController|null>(null);
  const active=useRef<{window:Window;controller:AbortController;timer?:ReturnType<typeof setTimeout>}|null>(null);

  useEffect(()=>{
    mounted.current=true;
    const saved=readPickupDispositionMarker(tenant);
    setPending(saved.marker);setStorageBlocked(saved.blocked);
    const lost=()=>{commandWork.current?.abort();networkEpoch.current++;setOffline(true);setNotice('');setHandoffCode('');setRetryAllowed(false);};
    const restored=()=>setOffline(false);
    if(!navigator.onLine)lost();
    window.addEventListener('offline',lost);window.addEventListener('online',restored);
    return()=>{mounted.current=false;commandWork.current?.abort();window.removeEventListener('offline',lost);window.removeEventListener('online',restored);};
  },[tenant]);
  const current=(signal?:AbortSignal)=>mounted.current&&!signal?.aborted&&getActiveTenantId()===tenant&&navigator.onLine;
  const originalStation=!!pending&&pending.station!==station;
  useEffect(()=>()=> {
    const session=active.current;
    if(session){
      session.controller.abort();if(session.timer)clearTimeout(session.timer);
      session.window.close();active.current=null;
    }
  },[tenant,station]);

  function closeDisplay(){
    const session=active.current;active.current=null;
    if(session){
      session.controller.abort();if(session.timer)clearTimeout(session.timer);
      session.window.close();
    }
    setDisplayOpen(false);
  }
  function openDisplay(){
    closeDisplay();setDisplayError('');
    const screen=window.open('about:blank','_blank','popup,width=760,height=640');
    if(!screen){setDisplayError('The browser blocked the display window. Allow the popup to open it.');return;}
    let render:ReturnType<typeof setupScreen>;
    try{render=setupScreen(screen);}
    catch{screen.close();setDisplayError('Could not prepare a private display window.');return;}
    const session:{window:Window;controller:AbortController;timer?:ReturnType<typeof setTimeout>}={
      window:screen,controller:new AbortController(),
    };
    active.current=session;setDisplayOpen(true);render(null);
    async function refresh(){
      if(session.controller.signal.aborted)return;
      if(screen?.closed){closeDisplay();return;}
      try{
        const snapshot=await api.pickupBoard(tenant,station,session.controller.signal);
        if(session.controller.signal.aborted)return;
        if(!Array.isArray(snapshot.ready)||snapshot.ready.some(code=>typeof code!=='string'||!codePattern.test(code))){
          throw new Error('Unexpected display data');
        }
        render(snapshot.ready);setDisplayError('');
      }catch{
        if(session.controller.signal.aborted)return;
        render(null);setDisplayError('The display is paused. Check connectivity or station access.');
      }
      if(!session.controller.signal.aborted)session.timer=setTimeout(()=>void refresh(),4000);
    }
    void refresh();
  }

  async function record(work:(signal:AbortSignal)=>Promise<void>){
    if(lock.current||offline||storageBlocked||batchBlocked||!current())return;
    const controller=new AbortController();commandWork.current=controller;
    lock.current=true;setBusy(true);setProblem('');setNotice('');
    try{await work(controller.signal);}
    catch(error){
      const saved=readPickupDispositionMarker(tenant);
      if(current(controller.signal)){setPending(saved.marker);setStorageBlocked(saved.blocked);setProblem(message(error));}
    }
    finally{if(commandWork.current===controller){commandWork.current=null;lock.current=false;if(mounted.current)setBusy(false);}}
  }
  function admit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const receipt=String(new FormData(event.currentTarget).get('receipt')??'').trim();
    if(pending)return;
    void record(async signal=>{
      const result=await api.admitPickup(tenant,station,receipt);
      if(!current(signal))return;
      if(!result||typeof result.code!=='string'||!codePattern.test(result.code))throw new Error('Unexpected pickup code');
      setNotice('Give the customer this pickup code: '+result.code+'. It appears only when every prep lane is ready.');
      setQueueRevision(n=>n+1);
    });
  }
  function end(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const code=pickupCode(handoffCode);
    if(originalStation||(!pending&&!code)||(pending&&!retryAllowed))return;
    void record(async signal=>{
      setRetryAllowed(false);
      const epoch=networkEpoch.current;
      const basis=pending??{tenant,station,code:code!,command:{action:disposition,commandId:crypto.randomUUID()}};
      const check=await api.pickupDisposition(tenant,station,basis.code,basis.command,signal);
      if(!current(signal)||networkEpoch.current!==epoch)return;
      if(!verifyPickupDisposition(check,basis))throw new Error('Mismatched pickup action evidence.');
      if(pending&&check.state==='recorded'){confirm(pending);return;}
      if(check.state!=='not_recorded'||!check.retryAllowed)throw new Error(basis.command.action==='collected'
        ?'Pickup is not ready for handoff. The original pickup is not eligible for this disposition. Refresh the board or check with prep staff.'
        :'The original pickup is not eligible for this disposition. Check with your manager.');
      const saved:PickupDispositionMarker={...basis,command:{...basis.command,expectedActorId:check.actorId}};
      try{retainPickupDispositionMarker(saved);}catch{
        setStorageBlocked(true);setProblem('This tab could not save the original pickup action. Nothing was sent. Ask a manager to reconcile the register.');return;
      }
      setPending(saved);
      let result:Awaited<ReturnType<typeof api.endPickup>>;
      try{result=await api.endPickup(tenant,station,saved.code,saved.command,signal);}catch(error){
        if(current(signal))setProblem('Could not verify the original pickup action. Check the saved action before recording another disposition.');
        if(!pending&&current(signal)&&statusCode(error)==='REGISTER_PICKUP_NOT_READY'){
          try{clearPickupDispositionMarker(saved);setPending(null);}catch{setStorageBlocked(true);}
        }
        return;
      }
      if(!current(signal))return;
      if(!confirmsPickupDisposition(result,{code:saved.code,action:saved.command.action}))throw new Error('Mismatched pickup receipt');
      const receipt=await api.pickupDisposition(tenant,station,saved.code,saved.command,signal);
      if(!current(signal))return;
      if(!verifyPickupDisposition(receipt,saved)||receipt.state!=='recorded')throw new Error('Could not confirm the original pickup receipt.');
      confirm(saved);
    });
  }
  function confirm(saved:PickupDispositionMarker){
    clearPickupDispositionMarker(saved);setPending(null);setRetryAllowed(false);setHandoffCode('');setDisposition('collected');
    setNotice('Pickup '+saved.code+' '+saved.command.action+'. Original disposition verified.');
    setQueueRevision(n=>n+1);
  }
  function checkSaved(){
    const saved=pending;if(!saved||originalStation)return;
    void record(async signal=>{
      setRetryAllowed(false);
      const receipt=await api.pickupDisposition(tenant,station,saved.code,saved.command,signal);
      if(!current(signal))return;
      if(!verifyPickupDisposition(receipt,saved))throw new Error('Mismatched pickup action evidence.');
      if(receipt.state==='recorded'){confirm(saved);return;}
      setRetryAllowed(receipt.retryAllowed);
      setNotice(receipt.retryAllowed?'No record of this exact action yet. Verify the physical handoff before explicitly retrying the same reference.':'No record of this exact action yet. Current pickup is not eligible; ask your manager. Do not repeat physical handoff.');
    });
  }
  return <section aria-label="Pickup display controls" style={{...cardStyle,display:'grid',gap:10,padding:12,minWidth:0}}>
    <h2>Pickup display</h2>
    <p>Use on a screen controlled by staff. The display shows anonymous ready codes only. No customer should use this browser session.</p>
    <button type="button" style={button} onClick={displayOpen?closeDisplay:openDisplay}>
      {displayOpen?'Close staff-operated display':'Open staff-operated display'}
    </button>
    {displayError&&<p role="alert">{displayError}</p>}
    {notice&&<p role="status">{notice}</p>}{problem&&<p role="alert">{problem}</p>}
    {storageBlocked&&<p role="alert">Saved pickup action storage is unavailable or unreadable. Disposition changes are blocked in this browser.</p>}
    {originalStation&&<p role="alert">A saved pickup action belongs to another station. Return to the original station before recording another handoff.</p>}
    <form aria-label="Admit paid pickup" onSubmit={admit} style={{display:'grid',gap:6}}>
      <label>Original paid receipt ID<input style={field} name="receipt" required minLength={36} maxLength={36}
        disabled={busy||!!pending||offline||storageBlocked||batchBlocked} autoComplete="off"/></label>
      <button style={button} disabled={busy||!!pending||offline||storageBlocked||batchBlocked}>Add paid pickup</button>
    </form>
    <FoodTruckPickupAdmissionRecovery key={'admission:'+tenant+':'+station} tenant={tenant} station={station} disabled={busy||!!pending||offline||storageBlocked||batchBlocked} onAdmitted={()=>setQueueRevision(n=>n+1)}/>
    <FoodTruckPickupStaffQueue tenant={tenant} station={station} revision={queueRevision} canUse={!pending&&!busy&&!offline&&!storageBlocked} onBatchBlocked={setBatchBlocked} onBatchRecorded={()=>setQueueRevision(n=>n+1)}
      onChoose={(code,action)=>{if(lock.current||pending||batchBlocked||storageBlocked||!current())return;setHandoffCode(code);setDisposition(action);handoffField.current?.focus();}}/>
    <PickupStatusLookup key={'lookup:'+tenant+':'+station} tenant={tenant} station={station} canUseReadyCode={!pending&&!busy&&!offline&&!storageBlocked&&!batchBlocked}
      onUseReadyCode={code=>{if(lock.current||pending||batchBlocked||storageBlocked||!current()||document.hidden)return;setHandoffCode(code);setDisposition('collected');handoffField.current?.focus();}}/>
    <form aria-label="Remove pickup code" onSubmit={end} style={{display:'grid',gap:6}}>
      {pending?<><p>Saved action: {pending.code} · {pending.command.action}. Do not repeat physical handoff. Check the original record first.</p>
        <button type="button" style={button} disabled={busy||offline||storageBlocked||originalStation} onClick={checkSaved}>Check saved pickup action</button></>:<>
        <label>Pickup code<input style={field} name="code" required minLength={6} maxLength={6} disabled={busy||offline||batchBlocked} ref={handoffField}
          value={handoffCode} onChange={event=>setHandoffCode(event.target.value.toUpperCase())} autoComplete="off"/></label>
        <PickupCodePad code={handoffCode} disabled={busy||offline||batchBlocked||storageBlocked||originalStation} change={setHandoffCode}/>
        <label>Disposition<select style={field} name="action" disabled={busy||offline||batchBlocked} value={disposition} onChange={event=>setDisposition(event.target.value==='dismissed'?'dismissed':'collected')}>
          <option value="collected">Collected by customer</option><option value="dismissed">Remove without handoff</option>
        </select></label>
      </>}
      <button style={button} disabled={busy||offline||storageBlocked||batchBlocked||originalStation||(pending?!retryAllowed:!pickupCode(handoffCode))}>{pending?'Retry saved pickup action':'Record disposition'}</button>
    </form>
  </section>;
}
