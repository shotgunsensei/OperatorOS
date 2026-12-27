'use client';
import {useEffect,useRef,useState} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodCateringCase} from '@/lib/auth';
import {exactCateringQuoteDocument,foodCateringQuoteDocument} from '@/lib/food-catering-quote-document';
import {buttonStyles} from '@/lib/design-tokens';

const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal' as const};
function downloadQuote(html:string,reference:string){
  const url=URL.createObjectURL(new Blob([html],{type:'text/html;charset=utf-8'})),link=document.createElement('a');
  try{link.href=url;link.download='catering-quote-'+reference+'.html';document.body.append(link);link.click();}
  finally{link.remove();setTimeout(()=>URL.revokeObjectURL(url),1500);}
}
export default function FoodTruckCateringQuoteDocument({tenant,source,disabled}:{tenant:string;source:FoodCateringCase;disabled:boolean}){
  const [document,setDocument]=useState(''),[ready,setReady]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const frame=useRef<HTMLIFrameElement>(null),pending=useRef<AbortController|null>(null);
  useEffect(()=>()=>{pending.current?.abort();pending.current=null;},[tenant,source.inquiry.id,source.quote?.requestId]);
  async function read(action:'preview'|'download'|'print'){
    if(pending.current||disabled)return;
    const withhold=()=>{setDocument('');setReady(false);setError('The exact approved quote could not be verified. Reopen the inquiry before printing or downloading.');};
    if(getActiveTenantId()!==tenant){withhold();return;}
    const controller=new AbortController();pending.current=controller;setBusy(true);setError('');
    try{
      const observed=await api.cateringInquiry(tenant,source.inquiry.id,controller.signal);
      if(controller.signal.aborted)return;
      if(getActiveTenantId()!==tenant){withhold();return;}
      const basis=exactCateringQuoteDocument(source,observed),html=foodCateringQuoteDocument(basis);
      if(action==='preview'){if(document!==html)setReady(false);setDocument(html);}
      else if(action==='download')downloadQuote(html,basis.reference);
      else{
        if(!ready||document!==html||!frame.current?.contentWindow)throw new Error('The print preview changed. Preview the exact quote again.');
        frame.current.contentWindow.print();
      }
    }catch{if(!controller.signal.aborted)withhold();}
    finally{if(pending.current===controller){pending.current=null;setBusy(false);}}
  }
  return <section aria-label="Approved quote document" style={{display:'grid',gap:8,minWidth:0}}>
    <h4 style={{margin:'8px 0 0'}}>Quote document</h4>
    <p style={{margin:0}}>Preview or download an itemized copy of this exact approved quote. Print using Letter paper or Save as PDF. The desk checks the current signed quote before every output. Nothing is sent or booked.</p>
    <div style={{display:'flex',flexWrap:'wrap',gap:8}}>
      <button type="button" style={button} disabled={busy||disabled} onClick={()=>void read('preview')}>Preview itemized quote</button>
      <button type="button" style={button} disabled={busy||disabled} onClick={()=>void read('download')}>Download quote document</button>
    </div>
    {busy&&<p role="status">Checking exact approved quote…</p>}
    {error&&<p role="alert">{error}</p>}
    {document&&<>
      <iframe ref={frame} title="Approved catering quote preview" srcDoc={document} sandbox="allow-same-origin allow-modals" onLoad={()=>setReady(true)}
        style={{display:'block',boxSizing:'border-box',width:'100%',minWidth:0,height:'clamp(420px,65vh,760px)',border:'1px solid #cedbe3',borderRadius:6,background:'#fff'}}/>
      <p style={{margin:0}}>Choose Print or Save as PDF in your browser dialog. The desk cannot confirm that a physical copy was printed.</p>
      <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
        <button type="button" style={button} disabled={busy||disabled||!ready} onClick={()=>void read('print')}>Print / Save as PDF</button>
        <button type="button" style={button} disabled={busy} onClick={()=>{setDocument('');setReady(false);setError('');}}>Close preview</button>
      </div>
    </>}
  </section>;
}
