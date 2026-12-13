'use client';

import {useEffect,useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';

type Release={material:{pet:string;label:string;instructions:string;video:string;revision:number};digest:string;acknowledgedAt:string|null};
const route='/api/pet-owner-homework-pilot';
const instant=(input:unknown):input is string=>typeof input==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(input);
function projected(value:unknown):value is Release{
  if(!value||typeof value!=='object'||Object.keys(value).length!==3||!('material' in value)||!('digest' in value)||!('acknowledgedAt' in value))return false;
  const material=value.material as Release['material'];
  return typeof value.digest==='string'&&/^[a-f0-9]{64}$/.test(value.digest)&&
    (value.acknowledgedAt===null||instant(value.acknowledgedAt))&&!!material&&Object.keys(material).length===5&&
    typeof material.pet==='string'&&material.pet.length<=160&&typeof material.label==='string'&&material.label.length<=100&&
    typeof material.instructions==='string'&&material.instructions.length<=2000&&typeof material.video==='string'&&
    (material.video===''||/^https:\/\/(?:www\.youtube\.com\/watch\?v=[A-Za-z0-9_-]{11}|vimeo\.com\/[1-9]\d{5,11})$/.test(material.video))&&
    Number.isSafeInteger(material.revision)&&material.revision>0;
}
const css={
  panel:{...cardStyle,padding:'clamp(12px, 3vw, 20px)',display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere',maxWidth:620,marginInline:'auto'},
  instructions:{whiteSpace:'pre-wrap',margin:0},
  quiet:{color:semantic.textMuted,margin:0},
} satisfies Record<string,CSSProperties>;

// Test-only staged profile, not linked, mounted, or authorized in hosted UI.
export function PetOwnerHomeworkReceipt(){
  const [release,setRelease]=useState<Release|null>(null),[status,setStatus]=useState(''),[busy,setBusy]=useState(false);
  const [confirmed,setConfirmed]=useState(false), op=useRef<AbortController|null>(null);
  useEffect(()=>()=>op.current?.abort(),[]);
  async function run(digest?:string){
    if(op.current)return;
    const controller=new AbortController();op.current=controller;
    setRelease(null);setConfirmed(false);setStatus('');setBusy(true);
    const options={credentials:'same-origin',cache:'no-store',signal:controller.signal} satisfies RequestInit;
    try{
      if(digest){
        const response=await fetch(route+'/acknowledge',{...options,method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({digest,consent:'received_homework_edition_v1'})});
        if(!response.ok)throw new Error();
        const receipt=await response.json();
        if(!receipt||Object.keys(receipt).length!==2||receipt.meaning!=='receipt_only'||!instant(receipt.acknowledgedAt))throw new Error();
      }
      const res=await fetch(route,options);
      if(!res.ok)throw new Error();
      const output:unknown=await res.json();
      if(!projected(output))throw new Error();
      if(!controller.signal.aborted)setRelease(output);
    }catch{
      if(!controller.signal.aborted)setStatus('No current homework release is available. Recheck access before trying again.');
    }finally{
      if(!controller.signal.aborted){op.current=null;setBusy(false);}
    }
  }
  function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(confirmed&&release)void run(release.digest);
  }
  return <section aria-label="Private Pet homework release" style={css.panel}>
    <h1 style={{margin:0}}>Your released homework</h1>
    <p style={css.quiet}>You can acknowledge receiving this edition. That does not mark any practice complete.</p>
    <div><button type="button" onClick={()=>void run()} disabled={busy} style={buttonStyles.secondary}>Check current homework</button></div>
    {status&&<p role="status">{status}</p>}
    {release&&<article aria-label="Released homework edition" style={css.panel}>
      <strong>{release.material.pet} · Edition {release.material.revision}</strong>
      <h2 style={{margin:0}}>{release.material.label}</h2>
      <p style={css.instructions}>{release.material.instructions}</p>
      {release.material.video&&<p style={css.quiet}>Optional clip reference: {release.material.video}</p>}
      {release.acknowledgedAt?<p role="status">Receipt recorded for this edition. Practice completion is not recorded.</p>:
        <form aria-label="Acknowledge homework receipt" onSubmit={submit} style={{display:'grid',gap:8}}>
          <label><input type="checkbox" checked={confirmed} onChange={event=>setConfirmed(event.target.checked)}/> I received this exact homework edition.</label>
          <div><button disabled={!confirmed||busy} style={buttonStyles.primary}>Acknowledge receipt</button></div>
        </form>}
    </article>}
  </section>;
}
