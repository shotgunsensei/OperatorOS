'use client';
import {useEffect,useRef,useState} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodKitchenLane,type FoodKitchenTicket} from '@/lib/auth';
import {buttonStyles} from '@/lib/design-tokens';
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
const escape=(s:string)=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
const suffix=(t:FoodKitchenTicket)=>t.orderId.slice(-6).toUpperCase();
function basis(t:FoodKitchenTicket){
 return JSON.stringify([t.drawerId,t.orderId,t.queuedAt,t.readyAt,t.revision,t.expedited??false,t.delay??null,t.pickupWindow??null,t.lines]);
}
function slip(t:FoodKitchenTicket,active:FoodKitchenLane,paper:58|80,checkedAt:string):string{
 if(t.readyAt!==null||!Number.isSafeInteger(t.revision)||t.revision<0||!Number.isFinite(Date.parse(t.queuedAt))||!(/^[a-f0-9]{6}$/i).test(suffix(t))||
    !Array.isArray(t.lines)||!t.lines.length||!t.lines.every(l=>typeof l.name==='string'&&typeof l.variantName==='string'&&Number.isSafeInteger(l.quantity)&&l.quantity>0&&typeof l.allergyNotes==='string'&&Array.isArray(l.modifiers)&&l.modifiers.every(m=>typeof m==='string')))throw Error('Invalid frozen lane ticket');
 const window=t.pickupWindow;
 const pickup=window&&window.state==='recorded'&&'start' in window?'<p>Recorded pickup window: '+escape(window.date+' · '+window.localStart+'–'+window.localEnd+' · '+window.timezone)+'</p>':window?'<p>Pickup window needs staff review.</p>':'';
 const items=t.lines.map(l=>'<article><strong>'+l.quantity+' × '+escape(l.name)+'</strong><p>'+escape(l.variantName)+'</p>'+
   l.modifiers.map(m=>'<p>+ '+escape(m)+'</p>').join('')+
   (l.allergyNotes?'<p class="allergy">ALLERGY NOTE: '+escape(l.allergyNotes)+'</p>':'<p>No recorded allergy note. Do not assume allergen-free.</p>')+'</article>').join('');
 return '<!doctype html><html lang="en"><meta charset="utf-8"><title>Prep slip '+suffix(t)+'</title><style>@page{size:'+paper+'mm auto;margin:3mm}body{font:12px system-ui,sans-serif;max-width:'+(paper-6)+'mm;margin:auto;color:#111;background:white;overflow-wrap:anywhere}h1{font-size:20px;margin:6px 0}p{margin:4px 0}article{border-top:1px dashed #222;padding:7px 0;break-inside:avoid}article strong{font-size:15px}.allergy{border:2px solid #111;padding:4px;font-weight:900}</style><body><h1>PREP '+suffix(t)+'</h1><p>'+escape(active.label)+' · '+(active.lane==='hot'?'HOT':'COLD')+' PREP</p><p>Revision '+t.revision+' · checked '+escape(checkedAt)+'</p>'+
  (t.expedited?'<p><strong>MANAGER APPROVED PRIORITY</strong></p>':'')+(t.delay?.action==='report'?'<p><strong>Reported delay — check live lane before cooking.</strong></p>':'')+pickup+items+
  '<p><strong>Staff work copy only.</strong> Recheck the live ticket before preparing or handing off. Printing is not a prep action, sale, customer receipt or proof of completion.</p></body></html>';
}
export default function FoodTruckKitchenPrepSlip({tenant,active,ticket,disabled,isCurrent}:{tenant:string;active:FoodKitchenLane;ticket:FoodKitchenTicket;disabled:boolean;isCurrent:()=>boolean}){
 const [paper,setPaper]=useState<58|80>(58),[preview,setPreview]=useState<{basis:string;html:string;at:number}|null>(null),[busy,setBusy]=useState(false),[loaded,setLoaded]=useState(false),[notice,setNotice]=useState(''),[expired,setExpired]=useState(false);
 const frame=useRef<HTMLIFrameElement>(null),req=useRef<AbortController|null>(null);
 useEffect(()=>()=>req.current?.abort(),[]);
 const current=basis(ticket),prepared=preview&&preview.basis===current&&!expired&&!disabled;
 useEffect(()=>{if(!preview)return;const t=setTimeout(()=>setExpired(true),Math.max(0,15000-(Date.now()-preview.at)));return()=>clearTimeout(t);},[preview]);
 async function refresh(){
  if(disabled||busy||!isCurrent()||getActiveTenantId()!==tenant||document.hidden)return;
  req.current?.abort();const controller=new AbortController();req.current=controller;setBusy(true);setPreview(null);setLoaded(false);setExpired(false);setNotice('');
  try{
   const r=await api.kitchenQueue(tenant,active.stationId,active.lane,'active',null,controller.signal,suffix(ticket));
   if(controller.signal.aborted||getActiveTenantId()!==tenant||!navigator.onLine||document.hidden)return;
   const exact=r.tickets.filter(t=>t.orderId===ticket.orderId&&t.drawerId===ticket.drawerId);
   if(exact.length!==1||basis(exact[0])!==current)throw Error('The current lane ticket changed. Refresh before making a work copy.');
   const at=Date.now();setPreview({basis:current,html:slip(exact[0],active,paper,new Date(at).toISOString()),at});
  }catch(e){if(!controller.signal.aborted)setNotice(e instanceof Error?e.message:'Could not verify the current lane ticket.');}
  finally{if(req.current===controller){req.current=null;setBusy(false);}}
 }
 function usable(){return !!prepared&&Date.now()-preview!.at<15000&&isCurrent()&&getActiveTenantId()===tenant&&navigator.onLine&&!document.hidden;}
 function print(){if(!usable()||!loaded){setNotice('Work copy expired; refresh exact current ticket.');return;}
  try{if(!frame.current?.contentWindow)throw Error();frame.current.contentWindow.print();setNotice('Print dialog requested. Physical printing is not confirmed.');}catch{setNotice('Print dialog unavailable. Download the current work copy instead.');}
 }
 function download(){if(!usable()){setNotice('Work copy expired; refresh exact current ticket.');return;}
  const href=URL.createObjectURL(new Blob([preview!.html],{type:'text/html;charset=utf-8'}));const a=document.createElement('a');a.href=href;a.download='prep-'+active.lane+'-'+suffix(ticket)+'-r'+ticket.revision+'.html';a.click();setTimeout(()=>URL.revokeObjectURL(href),1000);
 }
 return <details><summary>Kitchen prep work slip</summary><section aria-label={'Kitchen prep slip '+suffix(ticket)} style={{display:'grid',gap:8,minWidth:0}}>
  <label>Prep paper width<select value={paper} disabled={busy||disabled} onChange={e=>{setPaper(e.target.value==='80'?80:58);setPreview(null);setLoaded(false);}}><option value="58">58 mm</option><option value="80">80 mm</option></select></label>
  <button type="button" style={button} disabled={busy||disabled} onClick={()=>void refresh()}>Review exact current prep slip</button>
  {notice&&<p role="status">{notice}</p>}
  {preview&&prepared?<><iframe ref={frame} title={'Prep work copy '+suffix(ticket)} srcDoc={preview.html} sandbox="allow-same-origin allow-modals" onLoad={()=>setLoaded(true)} style={{width:'100%',height:280,background:'white',border:'1px solid'}}/>
    <button type="button" style={button} disabled={!loaded||disabled} onClick={print}>Print prep work slip</button>
    <button type="button" style={button} disabled={disabled} onClick={download}>Download prep work slip</button>
  </>:preview?<p>Ticket changed or work copy expired. Review the exact current ticket again.</p>:null}
 </section></details>;
}
