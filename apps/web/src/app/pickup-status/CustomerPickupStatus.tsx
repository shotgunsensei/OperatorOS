'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';

const tokenPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.[0-9a-f]{64}$/;
const unavailable='Pickup status unavailable. Please check with staff.';
export default function CustomerPickupStatus(){
  const [token,setToken]=useState(''),[status,setStatus]=useState(''),[busy,setBusy]=useState(false),[offline,setOffline]=useState(false);
  const active=useRef<AbortController|null>(null),expires=useRef<ReturnType<typeof setTimeout>|null>(null);
  function clearStatus(){
    active.current?.abort();active.current=null;
    if(expires.current)clearTimeout(expires.current);expires.current=null;
    setStatus('');setBusy(false);
  }
  useEffect(()=>{
    // Fragments never leave the browser in a request. Remove it from the
    // visible URL and history entry before we allow a status request.
    const supplied=window.location.hash.slice(1);
    if(window.location.hash){
      try{window.history.replaceState(window.history.state,'',window.location.pathname);}
      catch{setStatus(unavailable);return;}
      if(tokenPattern.test(supplied))setToken(supplied);else setStatus(unavailable);
    }
    const lost=()=>{clearStatus();setOffline(true);},restored=()=>{clearStatus();setOffline(false);};
    const hidden=()=>{if(document.hidden)clearStatus();};
    if(!navigator.onLine)lost();
    window.addEventListener('offline',lost);window.addEventListener('online',restored);
    document.addEventListener('visibilitychange',hidden);
    return ()=>{active.current?.abort();if(expires.current)clearTimeout(expires.current);
      window.removeEventListener('offline',lost);window.removeEventListener('online',restored);document.removeEventListener('visibilitychange',hidden);};
  },[]);
  async function check(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!tokenPattern.test(token)||busy||offline||!navigator.onLine||document.hidden||active.current||window.location.hash)return;
    clearStatus();const c=new AbortController();active.current=c;setBusy(true);
    try{
      const response=await fetch('/api/public/food-pickup/status',{method:'POST',credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer',
        signal:c.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({token})});
      if(!response.ok)throw Error();
      const value:unknown=await response.json();
      if(c.signal.aborted||active.current!==c||document.hidden)return;
      if(!value||typeof value!=='object'||Object.keys(value).length!==1||!('state' in value)||(value.state!=='ready'&&value.state!=='preparing'))throw Error();
      setStatus(value.state==='ready'?'Ready when checked. Show your original pickup code to staff.':'Not ready yet. Check again in a moment.');
      expires.current=setTimeout(()=>{setStatus('Status expired. Check again.');expires.current=null;},12_000);
    }catch{
      if(!c.signal.aborted&&active.current===c)setStatus(unavailable);
    }finally{
      if(active.current===c){active.current=null;setBusy(false);}
    }
  }
  return <main style={{maxWidth:460,margin:'0 auto',padding:24,color:'#14232f',background:'#fff',minHeight:'100vh',boxSizing:'border-box'}}>
    <h1>Check your pickup</h1>
    <p>Use the private link or access code given to you by the food truck. It only shows whether the pickup is ready and does not confirm handoff or payment.</p>
    <form aria-label="Check private pickup status" onSubmit={event=>void check(event)} style={{display:'grid',gap:12}}>
      <label>Private access code<input type="password" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={101} value={token}
        onChange={event=>{clearStatus();setToken(event.target.value.trim());}} style={{display:'block',boxSizing:'border-box',width:'100%',minHeight:48,padding:8,border:'1px solid #64748b',borderRadius:6}}/></label>
      <button disabled={busy||offline||!tokenPattern.test(token)} type="submit" style={{minHeight:48,borderRadius:6,background:'#143b4b',color:'#fff',fontWeight:700}}>Check pickup status</button>
      <button type="button" onClick={()=>{clearStatus();setToken('');}} style={{minHeight:44}}>Clear access code</button>
    </form>
    {offline&&<p role="status">Offline. Pickup status is not verified.</p>}
    {!offline&&status&&<p role="status" style={{fontSize:20,fontWeight:700}}>{status}</p>}
    <p>Sharing this access code lets another person check the same pickup status. Keep it private. Contact the food truck for changes or questions.</p>
  </main>;
}
