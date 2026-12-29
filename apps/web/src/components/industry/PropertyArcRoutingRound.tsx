'use client';
import {useState,useRef,useEffect} from 'react';
import {ClipboardCheck} from 'lucide-react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Choice={id:string;name:string};
type Row={id:string;title:string;unitId:string|null;revision:number;draftId?:string;status:string};
type Entry={caseId:string;unitId:string;revision:number;draftId:string;reviewerId:string};
type Receipt=Entry&{assignedBy:string};
const card={...cardStyle,display:'grid',gap:space.sm,minWidth:0,padding:space.md,overflowWrap:'anywhere'} as const;
const input={width:'100%',minHeight:44,minWidth:0,boxSizing:'border-box'} as const;
const btn={...buttonStyles.primary,minHeight:44,maxWidth:'100%',whiteSpace:'normal'} as const;
const root='/api/modules/hoa-property-management/architectural-review/routing-round';
export default function PropertyArcRoutingRound({tenantId,rows,units,reviewers,disabled,refresh}:{tenantId:string;rows:Row[];units:Choice[];reviewers:Choice[];disabled:boolean;refresh:()=>void}){
 const [chosen,setChosen]=useState<Record<string,string>>({}),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<Entry[]|null>(null),[receipt,setReceipt]=useState<Receipt[]|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);
 const sourceKey=(r:Row)=>r.id+':'+r.revision+':'+r.draftId+':'+r.unitId;
 const eligible=rows.filter(r=>r.status==='unassigned'&&r.unitId&&r.draftId&&units.some(u=>u.id===r.unitId));
 const entries=eligible.filter(r=>chosen[sourceKey(r)]).map(r=>({caseId:r.id,unitId:r.unitId!,revision:r.revision,draftId:r.draftId!,reviewerId:chosen[sourceKey(r)]}));
 const selectionCurrent=Object.values(chosen).filter(Boolean).length===entries.length;
 function run(command:Entry[],verify:boolean){if(active.current||disabled||getActiveTenantId()!==tenantId)return;const c=new AbortController();active.current=c;setBusy(true);setError('');setPending(command);
  void(async()=>{const res=await fetch(root+(verify?'/verify':''),{method:verify?'POST':'PUT',credentials:'same-origin',redirect:'error',cache:'no-store',signal:c.signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},body:JSON.stringify({entries:command,routingOnlyConfirmed:true})});
    if(!res.ok||!res.headers.get('cache-control')?.includes('no-store')||getActiveTenantId()!==tenantId)throw Error('Unconfirmed');
    const data=await res.json() as {receipts:Receipt[]};
    if(!Array.isArray(data.receipts)||data.receipts.length!==command.length||!command.every(e=>data.receipts.filter(r=>r.caseId===e.caseId&&r.unitId===e.unitId&&r.revision===e.revision&&r.draftId===e.draftId&&r.reviewerId===e.reviewerId&&typeof r.assignedBy==='string'&&r.assignedBy.length>0).length===1))throw Error('Unconfirmed');
    if(c.signal.aborted||getActiveTenantId()!==tenantId)return;
    setReceipt(data.receipts);setPending(null);setConfirmed(false);setChosen({});refresh();
  })().catch(()=>{if(!c.signal.aborted)setError('Routing not confirmed. Check exact current assignments without submitting again, or discard this selection and refresh before making a new request.');}).finally(()=>{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}});
 }
 if(eligible.length<2&&!pending&&!receipt)return null;
 return <section aria-label="Architectural reviewer routing round" style={card}>
 <header style={{...card,background:'linear-gradient(110deg,#101d2c,#26354b)',color:'#f7fafc'}}><small>HOA / REVIEW ROUTING</small><h3 style={{margin:0}}><ClipboardCheck size={19}/> Assign independent reviewers</h3><p style={{margin:0}}>Route 2–8 exact unassigned requests to their own eligible reviewer in one operation. No packet content, recommendation or external notice is released.</p></header>
 {error&&<p role="alert">{error}</p>}
 {receipt&&<div role="status" style={card}><strong>Current native routing confirmed for {receipt.length} requests.</strong>{receipt.map(r=><p key={r.caseId}>{rows.find(x=>x.id===r.caseId)?.title??r.caseId} / version {r.revision} / {reviewers.find(x=>x.id===r.reviewerId)?.name??r.reviewerId}</p>)}<button style={btn} type="button" onClick={()=>setReceipt(null)}>Close routing receipt</button></div>}
 {pending?<div style={card}><button type="button" style={btn} disabled={busy||disabled} onClick={()=>run(pending,true)}>Check current assigned reviewers</button><button type="button" style={buttonStyles.secondary} disabled={busy||disabled} onClick={()=>{setPending(null);setChosen({});setConfirmed(false);setError('');refresh();}}>Discard selection and refresh</button></div>:<form style={card} onSubmit={e=>{e.preventDefault();if(confirmed&&selectionCurrent&&entries.length>=2&&entries.length<=8)run(entries,false);}}>
 {eligible.map(r=><label key={r.id} style={{display:'grid',gap:5,minWidth:0}}><strong>{r.title}</strong><small>{units.find(u=>u.id===r.unitId)?.name} · Version {r.revision}</small><select aria-label={'Reviewer for '+r.title} style={input} disabled={busy||disabled} value={chosen[sourceKey(r)]??''} onChange={e=>{setChosen({...chosen,[sourceKey(r)]:e.target.value});setConfirmed(false);}}><option value="">Do not include</option>{reviewers.map(reviewer=><option key={reviewer.id} value={reviewer.id}>{reviewer.name}</option>)}</select></label>)}
 <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} disabled={busy||disabled}/> I reviewed the exact selected routing metadata and selected independent reviewers for each request.</label>
 <button style={btn} disabled={busy||disabled||!confirmed||!selectionCurrent||entries.length<2||entries.length>8}>Assign {entries.length} selected requests</button>{!selectionCurrent&&<p role="alert">A selected packet changed. Clear selection and review the current versions.</p>}<button type="button" style={buttonStyles.secondary} disabled={busy||disabled} onClick={()=>{setChosen({});setConfirmed(false);}}>Clear routing selection</button></form>}
 </section>;
}
