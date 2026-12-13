'use client';

import { useEffect,useRef,useState,type FormEvent } from 'react';
import { foodRegisterApi as api } from '@/lib/auth';
import { buttonStyles,cardStyle,semantic } from '@/lib/design-tokens';

type Terminal='collected'|'dismissed';
type Saved={code:string;command:{action:Terminal;commandId:string}};
const field={boxSizing:'border-box',width:'100%',minHeight:44,border:'1px solid '+semantic.border,
  borderRadius:6,background:semantic.bg,color:semantic.text,padding:8} as const;
const button={...buttonStyles.secondary,minHeight:46} as const;
const codePattern=/^[2-9A-HJKMNP-Z]{6}$/;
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

/** Register renders these controls only for a server-enabled pickup pilot station. */
export default function FoodTruckPickupDisplayPilot({tenant,station}:{tenant:string;station:string}) {
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const [problem,setProblem]=useState('');
  const [pending,setPending]=useState<Saved|null>(null);
  const [displayOpen,setDisplayOpen]=useState(false);
  const [displayError,setDisplayError]=useState('');
  const lock=useRef(false);
  const active=useRef<{window:Window;controller:AbortController;timer?:ReturnType<typeof setTimeout>}|null>(null);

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

  async function record(work:()=>Promise<void>){
    if(lock.current)return;
    lock.current=true;setBusy(true);setProblem('');setNotice('');
    try{await work();}
    catch(error){setProblem(message(error));}
    finally{lock.current=false;setBusy(false);}
  }
  function admit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const receipt=String(new FormData(event.currentTarget).get('receipt')??'').trim();
    if(pending)return;
    void record(async()=>{
      const result=await api.admitPickup(tenant,station,receipt);
      setNotice('Give the customer this pickup code: '+result.code+'. It appears only when every prep lane is ready.');
    });
  }
  function end(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const form=new FormData(event.currentTarget), code=String(form.get('code')??'').trim().toUpperCase();
    const action=form.get('action')==='dismissed'?'dismissed':'collected';
    void record(async()=>{
      const saved=pending??{code,command:{action,commandId:crypto.randomUUID()}};
      setPending(saved);
      try{
        const result=await api.endPickup(tenant,station,saved.code,saved.command);
        setPending(null);setNotice('Pickup '+result.code+' '+result.action+'.');
      }catch(error){if(refused.has(statusCode(error)))setPending(null);throw error;}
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
    <form aria-label="Admit paid pickup" onSubmit={admit} style={{display:'grid',gap:6}}>
      <label>Original paid receipt ID<input style={field} name="receipt" required minLength={36} maxLength={36}
        disabled={busy||!!pending} autoComplete="off"/></label>
      <button style={button} disabled={busy||!!pending}>Add paid pickup</button>
    </form>
    <form aria-label="Remove pickup code" onSubmit={end} style={{display:'grid',gap:6}}>
      {pending?<p>Saved action: {pending.code} · {pending.command.action}. Retry it to avoid duplicate handoff records.</p>:<>
        <label>Pickup code<input style={field} name="code" required minLength={6} maxLength={6} disabled={busy}/></label>
        <label>Disposition<select style={field} name="action" disabled={busy}>
          <option value="collected">Collected by customer</option><option value="dismissed">Remove without handoff</option>
        </select></label>
      </>}
      <button style={button} disabled={busy}>{pending?'Retry saved pickup action':'Record disposition'}</button>
    </form>
  </section>;
}
