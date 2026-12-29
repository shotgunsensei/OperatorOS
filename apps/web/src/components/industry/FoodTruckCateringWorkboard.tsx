'use client';
import {useEffect,useRef,useState} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodCateringInquiry,type FoodCateringReadiness} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
type Case=FoodCateringInquiry&{approved:boolean;closed?:true;withdrawn?:true};
type Row={source:Case;report:FoodCateringReadiness|null};
const labels={hot:'Hot prep',cold:'Cold prep',pack:'Packing'} as const;
const utc=(v:string)=>v.slice(0,16).replace('T',' ')+' UTC';
export default function FoodTruckCateringWorkboard({tenant,entries,more,disabled,onOpen}:{tenant:string;entries:Case[];more:boolean;disabled:boolean;onOpen:(id:string)=>void}){
 const candidates=entries.filter(e=>e.approved&&!e.closed&&!e.withdrawn);
 const [selected,setSelected]=useState<string[]>([]),[rows,setRows]=useState<Row[]|null>(null),[lane,setLane]=useState<'all'|keyof typeof labels>('all'),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const request=useRef<AbortController|null>(null),scope=candidates.map(x=>x.id).sort().join(',');
 useEffect(()=>{request.current?.abort();setSelected([]);setRows(null);setBusy(false);return()=>request.current?.abort();},[tenant,scope]);
 function invalidate(){request.current?.abort();request.current=null;setBusy(false);setRows(null);setNotice('');}
 async function read(){
  if(disabled||busy||!selected.length||selected.length>12||getActiveTenantId()!==tenant||!navigator.onLine||document.hidden)return;
  invalidate();const ctrl=new AbortController();request.current=ctrl;setBusy(true);
  const result:Row[]=[];
  const current=()=>!ctrl.signal.aborted&&getActiveTenantId()===tenant&&navigator.onLine&&!document.hidden;
  try{
   for(const source of candidates.filter(e=>selected.includes(e.id))){
    try{
     const c=await api.cateringInquiry(tenant,source.id);
     if(!current())throw Error();
     if(c.inquiry.id!==source.id||c.inquiry.reference!==source.reference||c.inquiry.serviceAt!==source.serviceAt||c.inquiry.headcount!==source.headcount||!c.quote||!c.prepBrief||c.closure||c.withdrawal)throw Error();
     const r=await api.cateringReadiness(tenant,source.id,c.quote.requestId);
     if(!current())throw Error();
     if(r.serviceAt!==source.serviceAt||r.headcount!==source.headcount||r.dueAt!==c.prepBrief.dueAt||!r.matchCode||!(/^[a-f0-9]{12}$/).test(r.matchCode)||
       !Number.isFinite(Date.parse(r.dueAt))||Date.parse(r.dueAt)>=Date.parse(r.serviceAt)||!Array.isArray(r.lines)||r.lines.length!==c.prepBrief.lines.length||r.lines.length<1||r.lines.length>20||new Set(r.lines.map(l=>l.lineNo)).size!==r.lines.length||
       r.lines.some(l=>{const expected=c.prepBrief!.lines[l.lineNo-1];return !Number.isInteger(l.lineNo)||!expected||l.item!==expected.item||l.lane!==expected.lane||!Object.hasOwn(labels,l.lane)||l.quantity!==expected.quantity||!Number.isInteger(l.quantity)||l.quantity<1||l.quantity>5000||
       !!l.review&&(!Number.isSafeInteger(l.review.revision)||l.review.revision<1||!['ready','needs_review','shortage'].includes(l.review.state)||l.review.state==='shortage'&&(!Number.isInteger(l.review.shortfall)||l.review.shortfall!<1||l.review.shortfall!>l.quantity)||l.review.state!=='shortage'&&l.review.shortfall!==null);}))throw Error();
     result.push({source,report:r});
    }catch{if(!current())throw Error();result.push({source,report:null});}
   }
   if(!current())return;
   setRows(result.sort((a,b)=>(a.report?.dueAt??'9999').localeCompare(b.report?.dueAt??'9999')||a.source.id.localeCompare(b.source.id)));setNotice('Reviewed '+result.length+' exact approved inquiries. No prep or dispatch status changed.');
  }catch{if(!ctrl.signal.aborted)setNotice('Could not verify the selected workboard. Refresh from the current inquiries.');}
  finally{if(request.current===ctrl){request.current=null;setBusy(false);}}
 }
 return <details><summary>Upcoming catering kitchen workboard</summary><section aria-label="Upcoming catering kitchen workboard" style={{...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <p>Review selected approved jobs together by prep deadline. Every line stays attached to its original quote. Do not combine equal item names into one batch or assume equivalent allergens or recipes. Open the original prep job to record actual counts.</p>
  {more&&<p>Only loaded inquiries are available here. Load older inquiries if needed.</p>}
  <fieldset disabled={disabled||busy} style={{minWidth:0}}><legend>Approved jobs to review ({selected.length}/12)</legend>
   {candidates.map(e=><label key={e.id} style={{display:'flex',gap:8,minHeight:44,alignItems:'center'}}><input type="checkbox" checked={selected.includes(e.id)} disabled={!selected.includes(e.id)&&selected.length>=12} onChange={event=>{invalidate();setSelected(old=>event.target.checked?[...old,e.id]:old.filter(x=>x!==e.id));}}/> {e.reference} · {utc(e.serviceAt)}</label>)}
  </fieldset>
  <button type="button" style={button} disabled={disabled||busy||!selected.length} onClick={()=>void read()}>Review selected catering prep jobs</button>
  {notice&&<p role="status">{notice}</p>}
  {rows&&<><label>Workboard prep lane<select value={lane} onChange={e=>setLane(e.target.value as typeof lane)}><option value="all">All lanes</option>{Object.entries(labels).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
   {rows.map(({source,report})=><article key={source.id} style={{...cardStyle,padding:10}} aria-label={'Catering work '+source.reference}><h4>{source.reference}</h4>
    {!report?<p>Exact approved prep evidence unavailable. Reopen original inquiry for review.</p>:<><p>Due {utc(report.dueAt)} · service {utc(report.serviceAt)} · approved match {report.matchCode}</p>
      {report.internalCloseout?<strong>Internal prep closeout recorded</strong>:<><strong>{Date.parse(report.dueAt)<Date.now()?'Prep deadline passed':'Upcoming prep deadline'} · {report.lines.filter(l=>!l.review||l.review.state==='needs_review').length} lines need count · {report.lines.filter(l=>l.review?.state==='shortage').length} recorded shortages</strong>
       {report.lines.filter(l=>lane==='all'||l.lane===lane).map(l=><p key={l.lineNo}><strong>{l.quantity} × {l.item}</strong> · {labels[l.lane]} · {!l.review||l.review.state==='needs_review'?'Needs physical review':l.review.state==='ready'?'Ready when reviewed':l.review.shortfall+' short when reviewed'}</p>)}</>}
    </>}
    <button type="button" style={button} disabled={disabled||busy} onClick={()=>onOpen(source.id)}>Open original catering prep {source.reference}</button>
   </article>)}
  </>}
 </section></details>;
}
