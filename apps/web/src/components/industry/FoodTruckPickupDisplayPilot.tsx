'use client';

import { useCallback,useEffect,useRef,useState,type FormEvent } from 'react';
import { foodRegisterApi as api,getActiveTenantId } from '@/lib/auth';
import { buttonStyles,cardStyle,semantic } from '@/lib/design-tokens';
import {pickupCode,pickupCodePattern as codePattern,confirmsPickupDisposition,pickupDispositionMarkerKey,readPickupDispositionMarker,samePickupDisposition,readPickupDispositionReceipt,type PickupDispositionMarker} from './food-pickup-handoff';

type Terminal='collected'|'dismissed';
const field={boxSizing:'border-box',width:'100%',minHeight:44,border:'1px solid '+semantic.border,
  borderRadius:6,background:semantic.bg,color:semantic.text,padding:8} as const;
const button={...buttonStyles.secondary,minHeight:46} as const;
const message=(error:unknown)=>typeof error==='object'&&error!==null&&'error' in error&&typeof error.error==='string'
  ?error.error:'Could not confirm the order. Please retry.';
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
    if(!exact||offline||!navigator.onLine||active.current)return;
    cancel();setStatus('');setReadyCode(null);setProblem('');setBusy(true);
    const controller=new AbortController();
    active.current=controller;
    expiry.current=setTimeout(()=>{
      cancel();setBusy(false);setReadyCode(null);setStatus('Status expired. Check again.');
    },staleAfterMs);
    try{
      const result=await api.pickupStatus(tenant,station,exact,controller.signal);
      if(controller.signal.aborted)return;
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
  return <form aria-label="Check one pickup" onSubmit={check} style={{display:'grid',gap:6,color:semantic.text}}>
    <label>Code to check<input style={field} value={code} required minLength={6} maxLength={6} autoComplete="off"
      autoCapitalize="characters" spellCheck={false} onChange={event=>{
        cancel();setCode(event.target.value.toUpperCase());setBusy(false);setStatus('');setReadyCode(null);setProblem('');
      }}/></label>
    <button type="submit" style={button} disabled={busy||offline||!codePattern.test(code)}>{busy?'Checking…':'Check status'}</button>
    {(offline||status)&&<p role="status">{offline?'Offline. Pickup status is not verified.':status}</p>}
    {readyCode&&canUseReadyCode&&!offline&&<button type="button" style={button} onClick={()=>{
      if(navigator.onLine&&readyCode===pickupCode(code))onUseReadyCode(readyCode);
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
  const [storageChecked,setStorageChecked]=useState(false);
  const [storageUnreadable,setStorageUnreadable]=useState(false);
  const commandWork=useRef<AbortController|null>(null);
  const markerKey=pickupDispositionMarkerKey(tenant,station);
  const recoveryBlocked=!storageChecked||storageUnreadable;
  const [handoffCode,setHandoffCode]=useState('');
  const [disposition,setDisposition]=useState<Terminal>('collected');
  const [offline,setOffline]=useState(false);
  const handoffField=useRef<HTMLInputElement>(null);
  const [displayOpen,setDisplayOpen]=useState(false);
  const [displayError,setDisplayError]=useState('');
  const lock=useRef(false);
  const active=useRef<{window:Window;controller:AbortController;timer?:ReturnType<typeof setTimeout>}|null>(null);

  useEffect(()=>{
    const lost=()=>{commandWork.current?.abort();setOffline(true);setNotice('');setHandoffCode('');};
    const restored=()=>setOffline(false);
    if(!navigator.onLine)lost();
    window.addEventListener('offline',lost);window.addEventListener('online',restored);
    return()=>{window.removeEventListener('offline',lost);window.removeEventListener('online',restored);};
  },[]);
  useEffect(()=>{
    try{setPending(readPickupDispositionMarker(sessionStorage.getItem(markerKey),tenant,station));}
    catch{setStorageUnreadable(true);}
    finally{setStorageChecked(true);}
    return ()=>{commandWork.current?.abort();};
  },[markerKey,tenant,station]);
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

  function originalMarker(saved:PickupDispositionMarker){
    const current=readPickupDispositionMarker(sessionStorage.getItem(markerKey),tenant,station);
    if(!samePickupDisposition(current,saved))throw new Error('Original pickup action could not be verified.');
    return current;
  }
  function keepMarker(saved:PickupDispositionMarker){
    const prior=readPickupDispositionMarker(sessionStorage.getItem(markerKey),tenant,station);
    if(prior&&!samePickupDisposition(prior,saved))throw new Error('An original pickup action is already pending.');
    sessionStorage.setItem(markerKey,JSON.stringify(saved));
    originalMarker(saved);
    setPending(saved);
  }
  function clearMarker(saved:PickupDispositionMarker){
    originalMarker(saved);sessionStorage.removeItem(markerKey);
    if(sessionStorage.getItem(markerKey)!==null)throw new Error('Original pickup recovery record could not be cleared.');
    setPending(null);setHandoffCode('');setDisposition('collected');
  }
  function complete(saved:PickupDispositionMarker){
    clearMarker(saved);
    setNotice('Pickup '+saved.code+' '+saved.command.action+'.');
  }
  const commandFor=(saved:PickupDispositionMarker)=>({...saved.command,expectedActorId:saved.actorId});
  async function exactRead(saved:PickupDispositionMarker,signal:AbortSignal){
    originalMarker(saved);
    const result=await api.pickupDisposition(tenant,station,saved.code,commandFor(saved),signal);
    if(signal.aborted||getActiveTenantId()!==tenant)throw new Error('Original pickup action could not be verified.');
    const exact=readPickupDispositionReceipt(result,{code:saved.code,...saved.command,actorId:saved.actorId});
    if(!exact)throw new Error('Original pickup action could not be verified.');
    return exact.state;
  }
  async function record(work:(signal:AbortSignal)=>Promise<void>){
    if(lock.current||recoveryBlocked||offline||!navigator.onLine||getActiveTenantId()!==tenant)return;
    const ctrl=new AbortController();commandWork.current=ctrl;
    lock.current=true;setBusy(true);setProblem('');setNotice('');
    try{await work(ctrl.signal);}
    catch(error){if(!ctrl.signal.aborted)setProblem(message(error));}
    finally{if(commandWork.current===ctrl){commandWork.current=null;lock.current=false;setBusy(false);}}
  }
  function admit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const receipt=String(new FormData(event.currentTarget).get('receipt')??'').trim();
    if(pending||recoveryBlocked)return;
    void record(async signal=>{
      const result=await api.admitPickup(tenant,station,receipt);
      if(signal.aborted||getActiveTenantId()!==tenant)return;
      if(!result||typeof result.code!=='string'||!codePattern.test(result.code))throw new Error('Unexpected pickup code');
      setNotice('Give the customer this pickup code: '+result.code+'. It appears only when every prep lane is ready.');
    });
  }
  function checkSaved(){
    const saved=pending;if(!saved)return;
    void record(async signal=>{
      try{
        const state=await exactRead(saved,signal);
        if(signal.aborted)return;
        if(state==='recorded'){complete(saved);return;}
        setNotice('No disposition is recorded for this code. Retry only the original action if you have checked what happened. Do not hand the order out twice.');
      }catch(error){
        if(signal.aborted)return;
        setProblem('The original pickup action could not be verified. Keep this saved action and ask a manager to reconcile it before another handoff.');
      }
    });
  }
  function end(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const code=pickupCode(handoffCode);
    if(recoveryBlocked||(!pending&&!code))return;
    void record(async signal=>{
      const retry=!!pending;
      let saved=pending;
      if(!saved){
        const command={action:disposition,commandId:crypto.randomUUID()};
        // Bind the recovery to the current signed actor before sending any
        // terminal write. This lookup performs no disposition itself.
        const result=await api.pickupDisposition(tenant,station,code!,command,signal);
        if(signal.aborted||getActiveTenantId()!==tenant)return;
        const checked=readPickupDispositionReceipt(result,{code:code!,...command});
        if(!checked||checked.state!=='not_recorded')throw new Error('Current pickup action could not be verified.');
        saved={tenant,station,actorId:checked.actorId,code:code!,command};
        try{keepMarker(saved);}
        catch{setStorageUnreadable(true);setProblem('This tab could not save the original pickup action. Nothing was sent. Ask a manager to reconcile the register.');return;}
      }else{
        try{originalMarker(saved);}
        catch{setStorageUnreadable(true);setProblem('This tab cannot verify its original pickup action. Ask a manager to reconcile the register.');return;}
      }
      let acknowledged=false;
      try{
        const result=await api.endPickup(tenant,station,saved.code,commandFor(saved),signal);
        if(signal.aborted||getActiveTenantId()!==tenant)return;
        if(!confirmsPickupDisposition(result,{code:saved.code,action:saved.command.action}))throw new Error('Mismatched pickup receipt');
        acknowledged=true;
        if(await exactRead(saved,signal)!=='recorded')throw new Error('Original pickup action could not be verified.');
        if(!signal.aborted)complete(saved);
      }catch(error){
        if(signal.aborted)return;
        // Only an initial, explicit no-write refusal can discard this marker.
        // A conflict, uncertain response, retry denial or actor change keeps
        // the immutable reference for attended review rather than creating a
        // second disposition. A successful HTTP reply alone is not enough.
        const initialNoWrite=statusCode(error)==='REGISTER_PICKUP_NOT_READY';
        if(!retry&&!acknowledged&&initialNoWrite){
          try{clearMarker(saved);}catch{setStorageUnreadable(true);}
          throw error;
        }
        setProblem('Could not verify the original pickup action. Check the saved action or retry its exact reference. Do not hand the order out twice.');
      }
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
    {storageUnreadable&&<p role="alert">This tab cannot verify its pickup recovery record. Ask a manager to reconcile it before recording another disposition.</p>}
    <form aria-label="Admit paid pickup" onSubmit={admit} style={{display:'grid',gap:6}}>
      <label>Original paid receipt ID<input style={field} name="receipt" required minLength={36} maxLength={36}
        disabled={busy||!!pending||offline||recoveryBlocked} autoComplete="off"/></label>
      <button style={button} disabled={busy||!!pending||offline||recoveryBlocked}>Add paid pickup</button>
    </form>
    <PickupStatusLookup key={tenant+':'+station} tenant={tenant} station={station} canUseReadyCode={!pending&&!busy&&!offline&&!recoveryBlocked}
      onUseReadyCode={code=>{if(lock.current||pending||recoveryBlocked||!navigator.onLine)return;setHandoffCode(code);setDisposition('collected');handoffField.current?.focus();}}/>
    <form aria-label="Remove pickup code" onSubmit={end} style={{display:'grid',gap:6}}>
      {pending?<><p>Saved action: {pending.code} · {pending.command.action}. Check or retry only this reference; do not hand the order out twice.</p>
        <button type="button" style={button} disabled={busy||offline||recoveryBlocked} onClick={checkSaved}>Check saved pickup action</button></>:<>
        <label>Pickup code<input style={field} name="code" required minLength={6} maxLength={6} disabled={busy||offline||recoveryBlocked} ref={handoffField}
          value={handoffCode} onChange={event=>setHandoffCode(event.target.value.toUpperCase())} autoComplete="off"/></label>
        <label>Disposition<select style={field} name="action" disabled={busy||offline||recoveryBlocked} value={disposition} onChange={event=>setDisposition(event.target.value==='dismissed'?'dismissed':'collected')}>
          <option value="collected">Collected by customer</option><option value="dismissed">Remove without handoff</option>
        </select></label>
      </>}
      <button style={button} disabled={busy||offline||recoveryBlocked||(!pending&&!pickupCode(handoffCode))}>{pending?'Retry saved pickup action':'Record disposition'}</button>
    </form>
  </section>;
}
