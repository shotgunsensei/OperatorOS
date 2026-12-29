'use client';
import {useState,useRef,useEffect} from 'react';
import {ClipboardCheck} from 'lucide-react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Action={topic:string;meetingTitle:string;revision:number;sourceAction:string;sourceDigest:string;followthrough:{id:string;directive:string}|null;completion?:{status:string;canVerify:boolean;evidenceReference?:string;completionSummary?:string;evidenceDigest?:string;returnLimitReached?:boolean}};
type Pin={followId:string;sourceDigest:string;evidenceDigest:string;reason:string;evidenceReturnConfirmed:true};
const card={...cardStyle,display:'grid',gap:space.sm,minWidth:0,padding:space.md,overflowWrap:'anywhere'} as const;
const button={...buttonStyles.primary,minHeight:44,maxWidth:'100%',whiteSpace:'normal'} as const;
const input={width:'100%',minWidth:0,boxSizing:'border-box',minHeight:44} as const;
const hex=(s:unknown)=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
async function hash(tenantId:string,pin:Pin){const payload=JSON.stringify(['hoa-board-completion-return-v1',tenantId,pin.followId,pin.evidenceDigest,pin.reason]);return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(payload))),x=>x.toString(16).padStart(2,'0')).join('');}
export default function PropertyBoardReturnCohort({tenantId,actions,disabled,onChanged}:{tenantId:string;actions:Action[];disabled:boolean;onChanged:()=>void}){
 const [reasons,setReasons]=useState<Record<string,{reason:string;confirmed:boolean}>>({}),[opened,setOpened]=useState(false),[pending,setPending]=useState<Pin[]|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[note,setNote]=useState('');
 const active=useRef<AbortController|null>(null);useEffect(()=>()=>active.current?.abort(),[]);
 const eligible=actions.flatMap(a=>{const c=a.completion,f=a.followthrough;if(!f||!c?.canVerify||c.status!=='submitted'||c.returnLimitReached||!c.evidenceReference||!c.completionSummary||!c.evidenceDigest||!hex(c.evidenceDigest))return [];return [{a,c,f,key:f.id+':'+a.sourceDigest+':'+c.evidenceDigest}];});
 const chosen=eligible.filter(r=>reasons[r.key]?.confirmed);
 const exact=Object.values(reasons).filter(r=>r.confirmed).length===chosen.length;
 const ready=exact&&chosen.length>=2&&chosen.length<=8&&chosen.every(r=>reasons[r.key].reason.trim().length>=8);
 function setReason(key:string,reason:string){setReasons(current=>({...current,[key]:{reason,confirmed:false}}));}
 function send(items:Pin[],verify=false){if(active.current||disabled||getActiveTenantId()!==tenantId)return;const c=new AbortController();active.current=c;setPending(items);setBusy(true);setError('');setNote('');
  void(async()=>{const expected=await Promise.all(items.map(async p=>({...p,returnDigest:await hash(tenantId,p)})));
   const res=await fetch('/api/modules/hoa-property-management/board-followthrough/return-cohort'+(verify?'/recover':''),{method:verify?'POST':'PUT',cache:'no-store',credentials:'same-origin',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify({items})});
   if(!res.ok||!res.headers.get('cache-control')?.includes('no-store')||c.signal.aborted||getActiveTenantId()!==tenantId)throw Error('Unconfirmed');
   const data=await res.json();if(!Array.isArray(data.receipts)||data.receipts.length!==items.length||new Set(data.receipts.map((r:any)=>r.returnedAt)).size!==1||!expected.every(p=>data.receipts.filter((r:any)=>r.followId===p.followId&&r.sourceDigest===p.sourceDigest&&r.evidenceDigest===p.evidenceDigest&&r.returnDigest===p.returnDigest&&r.status==='returned'&&Number.isFinite(Date.parse(r.returnedAt))).length===1))throw Error('Unconfirmed');
   if(!c.signal.aborted){setPending(null);setReasons({});setNote('Confirmed '+items.length+' exact private correction requests. Each assigned officer must correct their own record.');onChanged();}
  })().catch(()=>{if(!c.signal.aborted)setError('Correction round not confirmed. Check the exact current receipts without another submission, or discard and refresh.');}).finally(()=>{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}});
 }
 if(eligible.length<2&&!pending&&!note)return null;
 return <section aria-label="Return assigned board evidence for correction" style={card}><header style={{...card,background:'#19283b',color:'#f7fafc'}}><small>HOA / INDEPENDENT EVIDENCE REVIEW</small><h3 style={{margin:0}}><ClipboardCheck size={19}/> Return evidence for correction</h3><p>Return 2–8 individually reviewed completion records with separate correction reasons. This does not approve or close the signed action.</p></header>
 <button type="button" style={buttonStyles.secondary} disabled={busy||disabled||!!pending} onClick={()=>setOpened(!opened)}>{opened?'Hide correction desk':'Open correction desk'}</button>
 {error&&<p role="alert">{error}</p>}{note&&<p role="status">{note}</p>}{pending&&<div style={card}><button type="button" style={button} disabled={busy||disabled} onClick={()=>send(pending,true)}>Check exact original correction receipts</button><button type="button" style={buttonStyles.secondary} disabled={busy||disabled} onClick={()=>{setPending(null);setReasons({});setError('');onChanged();}}>Discard selection and reload</button></div>}
 {opened&&!pending&&<form style={card} onSubmit={e=>{e.preventDefault();if(ready)send(chosen.map(r=>({followId:r.f.id,sourceDigest:r.a.sourceDigest,evidenceDigest:r.c.evidenceDigest!,reason:reasons[r.key].reason.trim(),evidenceReturnConfirmed:true})));}}>
 {eligible.map(r=><section key={r.key} style={card}><strong>{r.a.topic}</strong><small>{r.a.meetingTitle} / Signed version {r.a.revision}</small><p>Signed action: {r.a.sourceAction}<br/>Assigned directive: {r.f.directive}</p><p>Evidence reference: {r.c.evidenceReference}<br/>Recorded completion: {r.c.completionSummary}</p><label>Correction reason for {r.a.topic}<textarea style={input} rows={3} maxLength={500} value={reasons[r.key]?.reason??''} onChange={e=>setReason(r.key,e.target.value)} disabled={busy||disabled}/></label><label><input type="checkbox" checked={!!reasons[r.key]?.confirmed} disabled={busy||disabled||(reasons[r.key]?.reason.trim().length??0)<8} onChange={e=>setReasons(current=>({...current,[r.key]:{reason:current[r.key]?.reason??'',confirmed:e.target.checked}}))}/> I reviewed the exact proof and this separate correction reason.</label></section>)}
 {!exact&&<p role="alert">A selected evidence record changed. Clear selection and review again.</p>}<button type="button" style={buttonStyles.secondary} disabled={busy||disabled} onClick={()=>setReasons({})}>Clear correction selections</button><button style={button} disabled={busy||disabled||!ready}>Return {chosen.length} selected evidence records</button></form>}
 </section>;
}
