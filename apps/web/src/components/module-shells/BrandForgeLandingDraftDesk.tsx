'use client';
import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {LayoutTemplate,FileText} from 'lucide-react';
import {getActiveTenantId} from '@/lib/auth';
type Row={id:string;tenant_id:string;campaign_id:string;title:string;slug:string;status:string;version:number;published_at:string|null;content:Record<string,unknown>;seo:Record<string,unknown>};
type Fields={title:string;headline:string;subheadline:string;body:string;ctaLabel:string;seoTitle:string;seoDescription:string};
type Command={id:string;expectedVersion:number;fields:Fields};
const panel:CSSProperties={display:'grid',gridTemplateColumns:'minmax(0,1fr)',gap:10,minWidth:0,overflowWrap:'anywhere',padding:12,border:'1px solid #7e759d',borderRadius:10,background:'#171427',color:'#f5f3ff'};
const button:CSSProperties={minHeight:44,minWidth:0,maxWidth:'100%',boxSizing:'border-box',padding:'8px 12px',border:'1px solid #bea4ff',background:'#342750',borderRadius:8,color:'#f4eaff',fontWeight:800,cursor:'pointer',whiteSpace:'normal'};
const field:CSSProperties={display:'grid',gap:5,minWidth:0};
const input:CSSProperties={width:'100%',minWidth:0,boxSizing:'border-box',padding:8,border:'1px solid #9589b0',background:'#0b0a13',color:'#fff',borderRadius:6};
const text=(value:unknown)=>typeof value==='string'?value:'';
const fields=(r:Row):Fields=>({title:r.title,headline:text(r.content.headline),subheadline:text(r.content.subheadline),body:text(r.content.body),ctaLabel:text(r.content.ctaLabel),seoTitle:text(r.seo.title),seoDescription:text(r.seo.description)});
class Refused extends Error{}
export default function BrandForgeLandingDraftDesk({tenantId,campaignId,pages,canWrite,disabled,onSaved}:{tenantId:string;campaignId:string;pages:Row[];canWrite:boolean;disabled:boolean;onSaved:(page:Row)=>void}){
 const [row,setRow]=useState<Row|null>(null),[draft,setDraft]=useState<Fields|null>(null),[pending,setPending]=useState<Command|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const active=useRef<AbortController|null>(null),root='/api/modules/brandforgeos/campaigns/'+encodeURIComponent(campaignId)+'/landing-pages/';
 useEffect(()=>()=>active.current?.abort(),[]);
 const exact=(r:Row,id:string)=>r?.id===id&&r.tenant_id===tenantId&&r.campaign_id===campaignId&&r.status==='draft'&&r.published_at===null&&Number.isSafeInteger(r.version)&&r.version>0&&r.content&&typeof r.content==='object'&&!Array.isArray(r.content)&&r.seo&&typeof r.seo==='object'&&!Array.isArray(r.seo);
 async function request(id:string,signal:AbortSignal,command?:Command){
  if(getActiveTenantId()!==tenantId)throw new Refused();
  const response=await fetch(root+encodeURIComponent(id),{method:command?'PATCH':'GET',cache:'no-store',credentials:'same-origin',redirect:'error',signal,headers:{'X-Tenant-Id':tenantId,...(command?{'Content-Type':'application/json'}:{})},...(command?{body:JSON.stringify({expectedVersion:command.expectedVersion,...command.fields})}:{})});
  if(getActiveTenantId()!==tenantId||[401,403,404].includes(response.status))throw new Refused();
  if(!response.ok)throw Error('Draft changed or unavailable');const data=await response.json() as Row;
  if(getActiveTenantId()!==tenantId||!exact(data,id))throw new Refused();return data;
 }
 function run(fn:(signal:AbortSignal)=>Promise<void>){if(active.current||disabled)return;const c=new AbortController();active.current=c;setBusy(true);setError('');setNotice('');void fn(c.signal).catch(e=>{if(!c.signal.aborted){if(e instanceof Refused){setRow(null);setDraft(null);setPending(null);setError('This draft is no longer available for editing.');}else setError('Could not confirm the exact current draft. Check its saved version before continuing.');}}).finally(()=>{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}});}
 function load(id:string){if(pending)return;setRow(null);setDraft(null);if(!id)return;run(async signal=>{const saved=await request(id,signal);if(!signal.aborted){setRow(saved);setDraft(fields(saved));}});}
 function matches(saved:Row,command:Command){return saved.version===command.expectedVersion+1&&JSON.stringify(fields(saved))===JSON.stringify(command.fields);}
 function save(command:Command,write:boolean){
  if(write&&!canWrite)return;setPending(command);run(async signal=>{
   let saved=await request(command.id,signal);if(!matches(saved,command)){
    if(saved.version!==command.expectedVersion){setRow(saved);setDraft(fields(saved));setPending(null);setError('Another edit changed this draft. Review its current content before making a new revision.');return;}
    if(!write){setError('No matching saved revision found. Retry this exact draft if still intended.');return;}
    const response=await request(command.id,signal,command);if(!matches(response,command))throw Error('Unconfirmed save');saved=await request(command.id,signal);if(!matches(saved,command))throw Error('Unconfirmed save');
   }
   if(signal.aborted)return;setRow(saved);setDraft(fields(saved));setPending(null);setNotice('Exact saved private draft verified. Nothing was published.');onSaved(saved);
  });
 }
 const editable=pages.filter(p=>p.status==='draft'&&p.campaign_id===campaignId&&p.tenant_id===tenantId);
 return <section aria-label="Landing draft visual composer" style={panel}><header style={{...panel,background:'linear-gradient(100deg,#161025f5,#2b1b4599),url(/app-brand/brandforgeos-hero.webp) center/cover #25183d'}}><small>BRANDFORGE / CAMPAIGN CREATIVE</small><h4 style={{margin:0,fontSize:21}}><LayoutTemplate size={18}/> Landing draft composer</h4><p>Build a private page concept and save its native copy revision. This does not publish a page or connect a provider.</p></header>
 {notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}{busy&&<p role="status">Checking the exact saved draft.</p>}
 <label style={field}>Saved campaign draft<select style={input} value={row?.id??''} disabled={busy||disabled||!!pending} onChange={e=>load(e.currentTarget.value)}><option value="">Choose a private draft</option>{editable.map(p=><option key={p.id} value={p.id}>{p.title} /{p.slug}</option>)}</select></label>
 {!editable.length&&<p>Create a draft above to begin editing its saved copy.</p>}
 {pending&&<div style={panel}><p>Original edit retained until the native revision is confirmed.</p><button style={button} disabled={busy||disabled} onClick={()=>save(pending,false)}>Check original landing draft revision</button><button style={button} disabled={busy||disabled||!canWrite} onClick={()=>save(pending,true)}>Retry exact landing draft revision</button></div>}
 {draft&&row&&<><article aria-label="Private landing concept preview" style={{...panel,background:'linear-gradient(145deg,#211a35,#080911)',padding:'clamp(14px,4vw,26px)',borderBottom:'3px solid #beadff'}}><small>PRIVATE CONCEPT / {row.slug}</small><h3 style={{fontSize:'clamp(22px,4vw,34px)',margin:0}}>{draft.headline||'Enter headline'}</h3>{draft.subheadline&&<p style={{fontSize:18}}>{draft.subheadline}</p>}<p style={{whiteSpace:'pre-wrap'}}>{draft.body}</p>{draft.ctaLabel&&<span style={{...button,display:'inline-block',justifySelf:'start',cursor:'default'}}>{draft.ctaLabel}</span>}<small>Visual concept only. No actionable link or hosted page.</small></article>
 <form aria-label="Edit private landing draft" style={field} onSubmit={e=>{e.preventDefault();if(!pending&&!busy&&canWrite)save({id:row.id,expectedVersion:row.version,fields:Object.fromEntries(Object.entries(draft).map(([k,v])=>[k,v.trim()])) as Fields},true);}}>
  <small><FileText size={16}/> Saved draft revision {row.version}</small>
  {([['title','Draft title',200],['headline','Headline',300],['subheadline','Subheading',500],['body','Page copy',8000],['ctaLabel','Call-to-action label',160],['seoTitle','SEO title',200],['seoDescription','SEO description',320]] as const).map(([k,label,max])=><label key={k} style={field}>{label}{k==='body'||k==='seoDescription'?<textarea style={input} rows={k==='body'?6:3} maxLength={max} disabled={busy||disabled||!canWrite||!!pending} value={draft[k]} onChange={e=>{const value=e.currentTarget.value;setDraft(old=>old&&({...old,[k]:value}));}}/>:<input style={input} required={k==='title'||k==='headline'} maxLength={max} disabled={busy||disabled||!canWrite||!!pending} value={draft[k]} onChange={e=>{const value=e.currentTarget.value;setDraft(old=>old&&({...old,[k]:value}));}}/>}</label>)}
  <button style={button} disabled={busy||disabled||!canWrite||!!pending||!draft.title.trim()||!draft.headline.trim()}>Save private landing draft revision</button>
 </form></>}
 </section>;
}
