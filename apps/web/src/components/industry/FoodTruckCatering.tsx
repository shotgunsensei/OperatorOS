'use client';

import {useEffect,useRef,useState,type FormEvent,type CSSProperties} from 'react';
import {getActiveTenantId,foodRegisterApi as api,type FoodCateringCase,type FoodCateringApproval,type FoodCateringLine,type FoodCateringClosureInput,type FoodCateringWithdrawalInput} from '@/lib/auth';
import FoodTruckCateringWitnessedAcceptance from './FoodTruckCateringWitnessedAcceptance';
import FoodTruckCateringInvoiceDraft from './FoodTruckCateringInvoiceDraft';
import FoodTruckCateringDepositPlan from './FoodTruckCateringDepositPlan';
import FoodTruckCateringCostPlan from './FoodTruckCateringCostPlan';
import FoodTruckCateringReadiness from './FoodTruckCateringReadiness';
import FoodTruckCateringWorkboard from './FoodTruckCateringWorkboard';
import FoodTruckCateringQuoteDocument from './FoodTruckCateringQuoteDocument';
import FoodTruckCateringMenuDraft from './FoodTruckCateringMenuDraft';
import FoodTruckCateringTimeField from './FoodTruckCateringTimeField';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';

const panel={...cardStyle,display:'grid',gap:10,padding:'clamp(10px,3vw,20px)',minWidth:0,overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
const field={display:'block',width:'100%',minWidth:0,minHeight:44,boxSizing:'border-box',padding:8,borderRadius:5,
  border:'1px solid '+semantic.border,background:semantic.bg,color:semantic.text} satisfies CSSProperties;
const label={display:'grid',gap:4,minWidth:0} satisfies CSSProperties;
const laneName={hot:'Hot prep',cold:'Cold prep',pack:'Packing'} as const;
const val=(form:FormData,key:string)=>String(form.get(key)??'').trim();
const utc=(input:string)=>{
  if(!/^20\d\d-\d\d-\d\dT\d\d:\d\d$/.test(input))throw new Error('Enter a date and time in UTC.');
  const date=new Date(input+':00.000Z');
  if(!Number.isFinite(date.valueOf())||date.toISOString().slice(0,16)!==input)throw new Error('Enter a valid UTC date and time.');
  return date.toISOString();
};
const whole=(raw:string,min:number,max:number)=>{
  if(!/^\d{1,7}$/.test(raw)||Number(raw)<min||Number(raw)>max)throw new Error('Use whole numbers in the indicated range.');
  return Number(raw);
};
const money=(cents:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(cents/100);
const time=(value:string)=><time dateTime={value}>{value.slice(0,16).replace('T',' ')} UTC</time>;
type Save=()=>Promise<void>;
type QuoteDraft={item:string;lane:FoodCateringLine['lane'];quantity:string;unitCents:string};
const blankQuote=():QuoteDraft=>({item:'',lane:'hot',quantity:'',unitCents:''});
type QuotePending={tenant:string;actorId:string;inquiryId:string;input:FoodCateringApproval};
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const validLines=(lines:FoodCateringLine[])=>Array.isArray(lines)&&lines.length>=1&&lines.length<=20&&lines.every(l=>l&&typeof l.item==='string'&&l.item.trim()===l.item&&l.item.length>0&&l.item.length<=60&&!/[\x00-\x1f\x7f@]/.test(l.item)&&['hot','cold','pack'].includes(l.lane)&&Number.isSafeInteger(l.quantity)&&l.quantity>=1&&l.quantity<=5000&&Number.isSafeInteger(l.unitCents)&&l.unitCents>=0&&l.unitCents<=999999);
const subtotal=(lines:FoodCateringLine[])=>lines.reduce((sum,l)=>sum+l.quantity*l.unitCents,0);
function readApproval(key:string,tenant:string):QuotePending|null{
  const raw=sessionStorage.getItem(key);if(raw===null)return null;
  const m=JSON.parse(raw) as QuotePending;
  if(!m||m.tenant!==tenant||typeof m.actorId!=='string'||!m.actorId||!uuid.test(m.inquiryId)||!m.input||!uuid.test(m.input.requestId)||m.input.managerApproved!==true||
    !validLines(m.input.lines)||subtotal(m.input.lines)<1||subtotal(m.input.lines)>100000000||typeof m.input.prepDueAt!=='string'||!/^20\d\d-\d\d-\d\dT\d\d:\d\d:00\.000Z$/.test(m.input.prepDueAt)||!Number.isFinite(Date.parse(m.input.prepDueAt)))throw Error('Saved quote approval could not be verified.');
  return m;
}
function matchesApproval(quote:FoodCateringCase['quote'],m:QuotePending){
  return !!quote&&quote.requestId===m.input.requestId&&quote.approvedBy===m.actorId&&quote.managerApproved===true&&quote.prepDueAt===m.input.prepDueAt&&quote.subtotalCents===subtotal(m.input.lines)&&
    Number.isFinite(Date.parse(quote.approvedAt))&&quote.lines.length===m.input.lines.length&&m.input.lines.every((l,i)=>{const r=quote.lines[i];return r.item===l.item&&r.lane===l.lane&&r.quantity===l.quantity&&r.unitCents===l.unitCents;});
}
/** Explicit planned serving ratio, rounded up once per quote line. */
function PortionPlanner({headcount,line,disabled,apply}:{headcount:number;line:number;disabled:boolean;apply:(value:string)=>void}){
 const [servings,setServings]=useState('1'),[guests,setGuests]=useState('1'),[extra,setExtra]=useState('0');
 const valid=Number.isSafeInteger(headcount)&&headcount>=1&&headcount<=5000&&/^\d{1,4}$/.test(servings)&&/^\d{1,4}$/.test(guests)&&/^\d{1,4}$/.test(extra)&&
  Number(servings)>=1&&Number(servings)<=5000&&Number(guests)>=1&&Number(guests)<=5000&&Number(extra)<=5000;
 const calculated=valid?Math.ceil(headcount*Number(servings)/Number(guests))+Number(extra):null;
 return <details><summary>Plan quantities from guest count</summary><section aria-label={'Portion planner for quote line '+line} style={panel}>
   <p>For this inquiry of {headcount} guests, enter the actual serving rule you intend to quote. Whole units round up; extra portions must be explicit. There is no reservation or automatic charge.</p>
   <label style={label}>Planned portions per group<input style={field} inputMode="numeric" maxLength={4} value={servings} disabled={disabled} onChange={e=>setServings(e.target.value)}/></label>
   <label style={label}>Guests per group<input style={field} inputMode="numeric" maxLength={4} value={guests} disabled={disabled} onChange={e=>setGuests(e.target.value)}/></label>
   <label style={label}>Additional planned portions<input style={field} inputMode="numeric" maxLength={4} value={extra} disabled={disabled} onChange={e=>setExtra(e.target.value)}/></label>
   <button type="button" style={button} disabled={disabled} onClick={()=>{setServings('1');setGuests('1');setExtra('0');}}>One portion per guest</button>
   {calculated!==null&&calculated<=5000?<strong aria-live="polite">Reviewed planned quantity: {calculated} whole portions</strong>:<p>Enter whole positive serving and guest groups, and a total between 1 and 5000 portions.</p>}
   <button type="button" style={button} disabled={disabled||calculated===null||calculated<1||calculated>5000} onClick={()=>{if(calculated!==null&&calculated>=1&&calculated<=5000)apply(String(calculated));}}>Use planned quantity for this line</button>
 </section></details>;
}
/** Draft recommendation from explicitly entered full line costs, not realized margin. */
function SalePricePlanner({quantity,item,line,disabled,apply}:{quantity:string;item:string;line:number;disabled:boolean;apply:(value:string)=>void}){
 const [cost,setCost]=useState(''),[target,setTarget]=useState(''),[reviewed,setReviewed]=useState(false);
 // Input is decimal dollars / percent, converted exactly to cents / basis points.
 const scaled=(raw:string,max:number):number|null=>{
   if(!/^\d{1,7}(?:\.\d{1,2})?$/.test(raw))return null;
   const [whole,fraction='']=raw.split('.'),n=Number(whole)*100+Number(fraction.padEnd(2,'0'));
   return Number.isSafeInteger(n)&&n>=0&&n<=max?n:null;
 };
 const units=/^\d{1,4}$/.test(quantity)?Number(quantity):0;
 const totalCost=scaled(cost,100000000),basisPoints=scaled(target,9500);
 let proposed:number|null=null;
 if(item.trim()&&units>=1&&units<=5000&&totalCost!==null&&totalCost>0&&basisPoints!==null){
   // Require gross line revenue * (1-target) >= the entered estimated cost.
   // Round upward once to an exact per-portion cent, never silently cap.
   const denominator=units*(10000-basisPoints);
   const n=Math.ceil(totalCost*10000/denominator);
   if(Number.isSafeInteger(n)&&n>=1&&n<=999999&&n*units<=100000000)proposed=n;
 }
 useEffect(()=>setReviewed(false),[quantity,item,cost,target]);
 return <details><summary>Plan price from reviewed line cost</summary><section aria-label={'Cost-based quote price for line '+line} style={panel}>
   <p>Enter your own complete estimated labor, ingredients, packaging and other intended direct line costs for all {units||'planned'} portions. This calculation does not look up costs, reserve stock, add tax, fees, or guarantee profit. Blank or zero cost does not produce a proposed price.</p>
   <label style={label}>Estimated total line cost (dollars)<input inputMode="decimal" style={field} value={cost} maxLength={10} disabled={disabled} onChange={e=>setCost(e.target.value)}/></label>
   <label style={label}>Target contribution percentage of line revenue<input inputMode="decimal" style={field} value={target} maxLength={5} disabled={disabled} onChange={e=>setTarget(e.target.value)}/></label>
   <div style={{display:'flex',flexWrap:'wrap',gap:6}}>{['15','25','30','40'].map(value=><button type="button" key={value} style={button} aria-pressed={target===value} disabled={disabled} onClick={()=>setTarget(value)}>{value}% target</button>)}</div>
   {proposed!==null&&totalCost!==null?<article style={panel} aria-live="polite"><strong>Proposed unit price: {money(proposed)}</strong>
     <p>Planned line subtotal {money(proposed*units)} · entered estimated line cost {money(totalCost)} · planned contribution before other costs {money(proposed*units-totalCost)}.</p>
     <p>Rounded upward to a cent per portion to meet the entered target. Only the proposed unit price is copied; the worksheet is not saved as actual cost evidence.</p>
     <label><input type="checkbox" checked={reviewed} disabled={disabled} onChange={e=>setReviewed(e.target.checked)}/> I reviewed the estimated cost, target, quantity and proposed price for this line.</label>
     <button type="button" style={button} disabled={disabled||!reviewed} onClick={()=>{apply(String(proposed));setReviewed(false);}}>Use proposed unit price in quote draft</button>
   </article>:<p>Enter a named item, positive cost, valid quantity and a target between 0 and 95%. Out-of-range proposals must be reviewed with an editable custom price.</p>}
 </section></details>;
}
const closeReasons={customer_withdrew:'Customer withdrew',capacity_unavailable:'Capacity unavailable',outside_service_area:'Outside service area',duplicate_inquiry:'Duplicate inquiry',not_proceeding:'Not proceeding'} as const;

export default function FoodTruckCatering({tenant}:{tenant:string}){
  const [page,setPage]=useState<Awaited<ReturnType<typeof api.cateringInquiries>>|null>(null);
  const [selected,setSelected]=useState<FoodCateringCase|null>(null);
  const [prepFocus,setPrepFocus]=useState<string|null>(null),prepHeading=useRef<HTMLElement|null>(null);
  useEffect(()=>{if(prepFocus&&selected?.inquiry.id===prepFocus){prepHeading.current?.focus();prepHeading.current?.scrollIntoView({block:'start'});setPrepFocus(null);}},[prepFocus,selected]);
  const [rows,setRows]=useState<QuoteDraft[]>([blankQuote()]),[approved,setApproved]=useState(false);
  const rowCount=rows.length;
  const [sourceId,setSourceId]=useState(''),[sourceQuote,setSourceQuote]=useState<FoodCateringCase|null>(null),[sourceReviewed,setSourceReviewed]=useState(false);
  const emptyDraft=rows.length===1&&!rows[0].item&&!rows[0].quantity&&!rows[0].unitCents;

  function editRow(index:number,changes:Partial<QuoteDraft>){setRows(old=>old.map((row,i)=>i===index?{...row,...changes}:row));setApproved(false);}
  const [pending,setPending]=useState<Save|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [epoch,setEpoch]=useState(0);
  const lock=useRef(false);
  const [quotePending,setQuotePending]=useState<QuotePending|null>(null),[quoteUnreadable,setQuoteUnreadable]=useState(false),[quoteChecked,setQuoteChecked]=useState(false),[quoteReview,setQuoteReview]=useState(false);
  const approvalKey='operatoros:catering-approval:'+tenant;
  useEffect(()=>{setQuoteReview(false);try{setQuotePending(readApproval(approvalKey,tenant));setQuoteUnreadable(false);}catch{setQuoteUnreadable(true);}setQuoteChecked(true);},[approvalKey,tenant]);
  const disabled=busy||!!pending||!!quotePending||quoteUnreadable||!quoteChecked;
  const draftLines=rows.map(r=>({item:r.item.trim(),lane:r.lane,quantity:/^\d{1,4}$/.test(r.quantity)?Number(r.quantity):NaN,unitCents:/^\d{1,6}$/.test(r.unitCents)?Number(r.unitCents):NaN}));
  const draftTotal=validLines(draftLines)?subtotal(draftLines):null;
  const reload=async(after?:string)=>{
    const next=await api.cateringInquiries(tenant,after);
    setPage(old=>({...next,entries:after?[...(old?.entries??[]),...next.entries]:next.entries}));
  };
  const open=async(id:string)=>{const next=await api.cateringInquiry(tenant,id);setSelected(next);setRows([blankQuote()]);setApproved(false);setSourceId('');setSourceQuote(null);setSourceReviewed(false);};
  const run=async(task:Save)=>{
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');
    try{await task();}catch(e){setError(e instanceof Error?e.message:'Could not confirm the catering action.');}
    finally{lock.current=false;setBusy(false);}
  };
  const save=(operation:Save,after:Save)=>void run(async()=>{
    const retry=()=>operation().then(()=>{setPending(null);return after();}).catch(e=>{
      if(e&&typeof e==='object'&&'code' in e&&typeof e.code==='string'&&!e.code.endsWith('_RETRY'))setPending(null);
      throw e;
    });
    setPending(()=>retry);
    await retry();
  });
  async function reviewPriorQuote(){
    if(disabled||!selected||selected.quote||selected.closure||!emptyDraft||!sourceId||sourceId===selected.inquiry.id)return;
    const destination=selected.inquiry.id,source=sourceId;
    await run(async()=>{
      setSourceQuote(null);setSourceReviewed(false);
      const [prior,current]=await Promise.all([api.cateringInquiry(tenant,source),api.cateringInquiry(tenant,destination)]);
      if(getActiveTenantId()!==tenant||prior.inquiry.id!==source||current.inquiry.id!==destination||current.quote||current.closure||
        !current.currentManagerId||prior.currentManagerId!==current.currentManagerId||!prior.quote||prior.withdrawal||prior.closure||
        !validLines(prior.quote.lines)||prior.quote.subtotalCents!==subtotal(prior.quote.lines))
        throw Error('Original approved quote or current inquiry could not be verified.');
      setSourceQuote(prior);
    });
  }
  function applyPriorQuote(reuse:boolean){
    if(disabled||lock.current||!selected||selected.quote||selected.closure||!emptyDraft||!sourceQuote?.quote||!sourceReviewed||
      sourceQuote.inquiry.id!==sourceId||sourceQuote.currentManagerId!==selected.currentManagerId||getActiveTenantId()!==tenant)return;
    const sameCount=sourceQuote.inquiry.headcount===selected.inquiry.headcount;
    setRows(sourceQuote.quote.lines.map(line=>({item:line.item,lane:line.lane,quantity:reuse&&sameCount?String(line.quantity):'',
      unitCents:reuse?String(line.unitCents):''})));
    setApproved(false);setSourceQuote(null);setSourceId('');setSourceReviewed(false);
  }
  function newInquiry(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(disabled)return;
    try{
      const form=new FormData(event.currentTarget),id=crypto.randomUUID(),input={
        reference:val(form,'reference').toUpperCase(),serviceAt:utc(val(form,'serviceAt')),headcount:whole(val(form,'headcount'),1,5000),
      };
      if(!/^[A-Z0-9][A-Z0-9-]{1,39}$/.test(input.reference))throw new Error('Use a short reference with letters, numbers or dashes.');
      save(async()=>{await api.createCateringInquiry(tenant,id,input);},async()=>{setEpoch(i=>i+1);await reload();await open(id);});
    }catch(e){setError(e instanceof Error?e.message:'Check the inquiry fields.');}
  }
  function repeatInquiry(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(disabled||!selected?.quote||selected.withdrawal||selected.closure||getActiveTenantId()!==tenant)return;
    try{
      const form=new FormData(event.currentTarget),source=selected,quote=selected.quote,id=crypto.randomUUID();
      const input={reference:val(form,'repeatReference').toUpperCase(),serviceAt:utc(val(form,'repeatServiceAt')),headcount:whole(val(form,'repeatHeadcount'),1,5000)};
      if(!form.get('repeatConfirmed')||!source.currentManagerId||!validLines(quote.lines)||quote.subtotalCents!==subtotal(quote.lines)||
        !/^[A-Z0-9][A-Z0-9-]{1,39}$/.test(input.reference)||input.reference===source.inquiry.reference||input.serviceAt===source.inquiry.serviceAt)
        throw Error('Review the exact prior quote and enter a distinct new reference and service time.');
      let verified=false;
      save(async()=>{
        if(!verified){
          const prior=await api.cateringInquiry(tenant,source.inquiry.id);
          if(getActiveTenantId()!==tenant||prior.currentManagerId!==source.currentManagerId||prior.inquiry.id!==source.inquiry.id||
            prior.inquiry.reference!==source.inquiry.reference||prior.inquiry.serviceAt!==source.inquiry.serviceAt||prior.inquiry.headcount!==source.inquiry.headcount||
            prior.closure||prior.withdrawal||!prior.quote||prior.quote.requestId!==quote.requestId||prior.quote.subtotalCents!==quote.subtotalCents||
            !validLines(prior.quote.lines)||prior.quote.lines.length!==quote.lines.length||
            prior.quote.lines.some((line,i)=>{const expected=quote.lines[i];return line.item!==expected.item||line.lane!==expected.lane||line.quantity!==expected.quantity||line.unitCents!==expected.unitCents;}))
            throw Error('Prior approved quote changed or is unavailable. Reopen the original before preparing a repeat inquiry.');
          verified=true;
        }
        if(getActiveTenantId()!==tenant)throw Error('Organization changed. Reopen the original inquiry.');
        await api.createCateringInquiry(tenant,id,input);
      },async()=>{
        const current=await api.cateringInquiry(tenant,id);
        if(getActiveTenantId()!==tenant||current.currentManagerId!==source.currentManagerId||current.inquiry.id!==id||
          current.inquiry.reference!==input.reference||Date.parse(current.inquiry.serviceAt)!==Date.parse(input.serviceAt)||current.inquiry.headcount!==input.headcount||
          current.quote||current.closure||current.withdrawal)throw Error('The new original inquiry could not be verified. Refresh inquiries before continuing.');
        setSelected(current);setRows(quote.lines.map(line=>({item:line.item,lane:line.lane,quantity:'',unitCents:''})));
        setApproved(false);setSourceId('');setSourceQuote(null);setSourceReviewed(false);await reload();
      });
    }catch(e){setError(e instanceof Error?e.message:'Check the repeat catering inquiry fields.');}
  }
  function closeInquiry(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!selected||selected.quote||selected.closure||disabled)return;
    const form=new FormData(event.currentTarget),reason=val(form,'reason') as FoodCateringClosureInput['reason'];
    if(!Object.hasOwn(closeReasons,reason)||form.get('confirmed')!=='on')return;
    const {id,reference,serviceAt,headcount}=selected.inquiry,command=crypto.randomUUID();
    const input:FoodCateringClosureInput={reference,serviceAt,headcount,reason,confirmed:true};
    save(async()=>{const r=await api.closeCateringInquiry(tenant,id,command,input);
      if(r.id!==command||r.inquiryId!==id||r.reason!==reason||r.reference!==reference||r.serviceAt!==serviceAt||r.headcount!==headcount)throw Error('Original inquiry disposition could not be confirmed.');
    },async()=>{await open(id);await reload();});
  }
  function reviseInquiry(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!selected||selected.quote||selected.closure||disabled)return;
    try{
      const form=new FormData(event.currentTarget),{id,reference,serviceAt,headcount}=selected.inquiry;
      const replacement={reference:val(form,'reference').toUpperCase(),serviceAt:utc(val(form,'serviceAt')),headcount:whole(val(form,'headcount'),1,5000)};
      if(!/^[A-Z0-9][A-Z0-9-]{1,39}$/.test(replacement.reference)||replacement.reference===reference)throw Error('Use a distinct new internal reference.');
      if(replacement.serviceAt===serviceAt&&replacement.headcount===headcount)throw Error('Change the service time or headcount.');
      if(form.get('confirmed')!=='on')return;
      const command=crypto.randomUUID(),replacementId=crypto.randomUUID(),input={original:{reference,serviceAt,headcount},replacement,replacementId,confirmed:true as const};
      save(async()=>{const out=await api.reviseCateringInquiry(tenant,id,command,input);
        if(out.closure.id!==command||out.closure.inquiryId!==id||out.closure.reason!=='inquiry_revised'||out.closure.replacementId!==replacementId||
          out.replacement.id!==replacementId||out.replacement.reference!==replacement.reference||out.replacement.serviceAt!==replacement.serviceAt||out.replacement.headcount!==replacement.headcount)throw Error('Exact replacement inquiry could not be confirmed.');
      },async()=>{await open(replacementId);await reload();});
    }catch(e){setError(e instanceof Error?e.message:'Check the replacement inquiry fields.');}
  }
  function withdrawQuote(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!selected?.quote||selected.withdrawal||disabled)return;
    const form=new FormData(event.currentTarget),reason=val(form,'reason') as FoodCateringWithdrawalInput['reason'];
    if(!['customer_withdrew','service_changed','capacity_unavailable','quote_not_proceeding'].includes(reason)||form.get('confirmed')!=='on')return;
    const id=selected.inquiry.id,quote=selected.quote,command=crypto.randomUUID();
    const input:FoodCateringWithdrawalInput={expectedSubtotalCents:quote.subtotalCents,expectedApprovedAt:quote.approvedAt,reason,confirmedNoCommitment:true};
    save(async()=>{const r=await api.withdrawCateringQuote(tenant,id,quote.requestId,command,input);
      if(r.commandId!==command||r.inquiryId!==id||r.quoteId!==quote.requestId||r.expectedSubtotalCents!==quote.subtotalCents||r.expectedApprovedAt!==quote.approvedAt||r.reason!==reason)throw Error('Exact quote withdrawal could not be confirmed.');
    },async()=>{await open(id);await reload();});
  }
  async function resolveApproval(marker:QuotePending,allowWrite:boolean){
    if(getActiveTenantId()!==tenant)throw Error('Organization changed. Reopen the original catering desk.');
    if(JSON.stringify(readApproval(approvalKey,tenant))!==JSON.stringify(marker))throw Error('The saved approval changed. No new quote was sent.');
    let current=await api.cateringInquiry(tenant,marker.inquiryId);
    if(current.currentManagerId!==marker.actorId||current.inquiry.id!==marker.inquiryId){setQuoteReview(false);throw Error('Sign in as the original manager to reconcile this approval.');}
    setQuoteReview(true);
    if(!current.quote&&!current.closure){
      if(!allowWrite)throw Error('No approval is recorded yet. Retry the exact saved quote only after reviewing the original lines.');
      try{
        const r=await api.approveCateringQuote(tenant,marker.inquiryId,{...marker.input,expectedActorId:marker.actorId});
        if(!matchesApproval(r,marker))throw Error('The original approval receipt could not be verified.');
      }catch(e){
        const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';
        if(['CATERING_INVALID','CATERING_TOTAL','CATERING_TIMING'].includes(code)){
          const again=await api.cateringInquiry(tenant,marker.inquiryId);
          if(again.currentManagerId===marker.actorId&&!again.quote&&!again.closure&&JSON.stringify(readApproval(approvalKey,tenant))===JSON.stringify(marker)){
            sessionStorage.removeItem(approvalKey);setQuotePending(null);
          }
        }
        throw e;
      }
      current=await api.cateringInquiry(tenant,marker.inquiryId);
    }
    if(getActiveTenantId()!==tenant||current.currentManagerId!==marker.actorId||JSON.stringify(readApproval(approvalKey,tenant))!==JSON.stringify(marker))throw Error('Could not reconcile the exact original manager and saved reference.');
    if(!matchesApproval(current.quote,marker)){
      if((current.quote&&current.quote.requestId!==marker.input.requestId)||current.closure){
        sessionStorage.removeItem(approvalKey);setQuotePending(null);setSelected(current);setRows([blankQuote()]);setApproved(false);
        throw Error('Another disposition is recorded. The saved quote was not approved; review the current inquiry.');
      }
      throw Error('The recorded quote does not match the exact saved approval. No additional action was taken.');
    }
    sessionStorage.removeItem(approvalKey);setQuotePending(null);setSelected(current);setRows([blankQuote()]);setApproved(false);
    await reload();
  }
  function approve(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!selected||selected.closure||disabled)return;
    try{
      const form=new FormData(event.currentTarget),id=selected.inquiry.id,actorId=selected.currentManagerId;
      if(!actorId)throw Error('Reload the inquiry to verify the current manager.');
      const lines=Array.from({length:rowCount},(_,i):FoodCateringLine=>{
        const item=val(form,'item'+i),lane=val(form,'lane'+i);
        if(!item||!['hot','cold','pack'].includes(lane))throw new Error('Enter each prep item and lane.');
        return {item,lane:lane as FoodCateringLine['lane'],quantity:whole(val(form,'quantity'+i),1,5000),
          unitCents:whole(val(form,'unitCents'+i),0,999999)};
      });
      if(!validLines(lines)||subtotal(lines)<1||subtotal(lines)>100000000)throw Error('Review valid quote lines and a positive subtotal no greater than $1,000,000.');
      if(form.get('approve')!=='on')throw new Error('Confirm internal approval before saving.');
      const input:FoodCateringApproval={requestId:crypto.randomUUID(),prepDueAt:utc(val(form,'prepDueAt')),managerApproved:true,lines};
      if(Date.parse(input.prepDueAt)>=Date.parse(selected.inquiry.serviceAt)||Date.parse(input.prepDueAt)<=Date.now())throw Error('Use a future prep deadline before service.');
      const marker={tenant,actorId,inquiryId:id,input};
      if(getActiveTenantId()!==tenant||readApproval(approvalKey,tenant))throw Error('Reconcile the original saved quote before approving another.');
      sessionStorage.setItem(approvalKey,JSON.stringify(marker));
      if(JSON.stringify(readApproval(approvalKey,tenant))!==JSON.stringify(marker))throw Error('The original approval could not be retained; no quote sent.');
      setQuoteReview(false);setQuotePending(marker);void run(()=>resolveApproval(marker,true));
    }catch(e){setError(e instanceof Error?e.message:'Check the quote fields.');}
  }
  return <section aria-label="Private catering desk" style={panel}>
    <h2>Private catering desk</h2>
    <p>Plan with an internal reference, not a customer name. Approved quotes can be exported explicitly by a manager; prep briefs stay private in this workspace. A manager may separately record a witnessed acceptance where enabled; this does not book the job, contact anyone, invoice, or move money.</p>
    {error&&<p role="alert">{error}</p>}
    {quoteUnreadable&&<p role="alert">The original approval reference cannot be verified. Do not approve a replacement before the manager reconciles the existing inquiry.</p>}
    {quotePending&&<section aria-label="Recover original catering quote approval" style={panel}><strong>Original quote approval is unconfirmed</strong><p>No new quote, payment or preparation request should be created while this is unresolved. Recheck the original signed manager before displaying its retained lines.</p>
      {quoteReview&&<><p>Retained {money(subtotal(quotePending.input.lines))} subtotal, prep due {time(quotePending.input.prepDueAt)}.</p><ul>{quotePending.input.lines.map((line,i)=><li key={i}>{line.quantity} × {line.item} · {money(line.unitCents)} each · {laneName[line.lane]}</li>)}</ul></>}
      <button type="button" style={button} disabled={busy} onClick={()=>void run(()=>resolveApproval(quotePending,false))}>Recover recorded original quote</button>
      <button type="button" style={button} disabled={busy||!quoteReview} onClick={()=>void run(()=>resolveApproval(quotePending,true))}>Retry exact saved quote approval</button>
    </section>}
    {pending&&<div><p role="status">The result is unconfirmed. Retry the original action before starting another.</p>
      <button type="button" style={button} disabled={busy} onClick={()=>void run(pending)}>Retry original catering action</button></div>}
    <form key={epoch} style={panel} aria-label="Record catering inquiry" onSubmit={newInquiry}>
      <label style={label}>Internal reference<input style={field} name="reference" required minLength={2} maxLength={40} disabled={disabled}/></label>
      <FoodTruckCateringTimeField name="serviceAt" label="Service date and time (UTC)" disabled={disabled}/>
      <label style={label}>Headcount<input style={field} name="headcount" inputMode="numeric" required disabled={disabled}/></label>
      <button style={button} disabled={disabled}>Save catering inquiry</button>
    </form>
    <button type="button" style={button} disabled={disabled} onClick={()=>void run(()=>reload())}>{page?'Refresh inquiries':'Load inquiries'}</button>
    {page?.entries.length===0&&<p>No private catering inquiries yet.</p>}
    {page&&<FoodTruckCateringWorkboard tenant={tenant} entries={page.entries} more={!!page.nextCursor} disabled={disabled||!!selected&&!selected.quote&&!emptyDraft} onOpen={id=>void run(async()=>{await open(id);setPrepFocus(id);})}/>}
    {page?.entries.map(entry=><button key={entry.id} type="button" style={button} disabled={disabled} onClick={()=>void run(()=>open(entry.id))}>
      {entry.reference} · {entry.closed?'Closed inquiry':entry.withdrawn?'Withdrawn quote':entry.approved?'Approved quote':'Inquiry'}
    </button>)}
    {page?.nextCursor&&<button type="button" style={button} disabled={disabled} onClick={()=>void run(()=>reload(page.nextCursor??undefined))}>Older inquiries</button>}
    {selected&&<article key={selected.inquiry.id} style={panel}>
      <h3>{selected.inquiry.reference}</h3>
      <p>{selected.inquiry.headcount} guests · Service {time(selected.inquiry.serviceAt)}</p>
      {selected.closure&&<section aria-label="Closed catering inquiry"><h4>{selected.closure.reason==='inquiry_revised'?'Superseded inquiry':'Closed without quote'}</h4><p>{selected.closure.reason==='inquiry_revised'?'Revised service details':closeReasons[selected.closure.reason]} — recorded {time(selected.closure.recordedAt)}. This inquiry is retained, but cannot be approved. Create a separate new inquiry if business resumes.</p>{selected.closure.replacementId&&<button type="button" style={button} disabled={disabled} onClick={()=>void run(()=>open(selected.closure!.replacementId!))}>Open exact replacement inquiry</button>}</section>}
      {selected.quote&&!selected.closure&&!selected.withdrawal&&<details><summary>Plan a repeat catering request</summary>
       <form aria-label="Create a separate repeat catering inquiry" style={panel} onSubmit={repeatInquiry}>
        <p>Keep this approved original intact. Create a distinct inquiry for a new service date, then begin its editable quote using only the old item names and prep lanes. Quantities and prices start blank; no approval, acceptance, deposit, balance or prep outcome is copied.</p>
        <label style={label}>Repeat inquiry reference<input style={field} name="repeatReference" required maxLength={40} disabled={disabled}/></label>
        <FoodTruckCateringTimeField name="repeatServiceAt" label="New repeat service date (UTC)" disabled={disabled}/>
        <label style={label}>Repeat guest count<input style={field} name="repeatHeadcount" required inputMode="numeric" defaultValue={selected.inquiry.headcount} disabled={disabled}/></label>
        <label><input type="checkbox" name="repeatConfirmed" required disabled={disabled}/> I reviewed this distinct request and will reprice its new quote.</label>
        <button style={button} disabled={disabled}>Create repeat inquiry and item draft</button>
       </form></details>}
      {!selected.quote&&!selected.closure&&<details><summary>Revise service date or guest count</summary>
        <form aria-label="Replace unquoted catering inquiry" style={panel} onSubmit={reviseInquiry}>
          <p>Keep the original inquiry as an immutable record and open a replacement ready for quoting. Nothing is booked or communicated.</p>
          <label style={label}>New internal reference<input style={field} name="reference" required maxLength={40} disabled={disabled}/></label>
          <FoodTruckCateringTimeField name="serviceAt" label="Revised service date (UTC)" initial={selected.inquiry.serviceAt.slice(0,16)} disabled={disabled}/>
          <label style={label}>Revised headcount<input style={field} name="headcount" required inputMode="numeric" defaultValue={selected.inquiry.headcount} disabled={disabled}/></label>
          <label><input name="confirmed" required type="checkbox" disabled={disabled}/> Replace this exact inquiry without a quote.</label>
          <button style={button} disabled={disabled}>Record revised catering inquiry</button>
        </form></details>}
      {!selected.quote&&!selected.closure&&<details><summary>Close unquoted inquiry</summary><form aria-label="Close unquoted inquiry" style={panel} onSubmit={closeInquiry}>
        <p>Close this exact inquiry without creating a quote or booking. No message, payment, or refund is sent.</p>
        <label style={label}>Reason<select style={field} name="reason" required disabled={disabled}><option value="">Select reason</option>{Object.entries(closeReasons).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
        <label><input name="confirmed" type="checkbox" required disabled={disabled}/> I reviewed this exact inquiry and no quote should be issued.</label>
        <button style={button} disabled={disabled}>Record closed inquiry</button>
      </form></details>}
      {!selected.quote&&!selected.closure&&<form aria-label="Approve catering quote" style={panel} onSubmit={approve}>
        {emptyDraft&&page?.entries.some(e=>e.id!==selected.inquiry.id&&e.approved&&!e.withdrawn&&!e.closed)&&<details><summary>Reuse a prior approved catering quote</summary><section style={panel} aria-label="Reuse prior catering quote">
          <p>Load the exact earlier private quote. Use item names and lanes only, or explicitly reuse historical unit prices and quantities as an editable starting point. Different guest counts require new quantities; no old acceptance, payment, deadline or prep state is copied.</p>
          <label style={label}>Prior approved inquiry<select style={field} value={sourceId} disabled={disabled} onChange={e=>{setSourceId(e.target.value);setSourceQuote(null);setSourceReviewed(false);}}>
            <option value="">Choose an approved inquiry</option>{page.entries.filter(e=>e.id!==selected.inquiry.id&&e.approved&&!e.withdrawn&&!e.closed).map(e=><option key={e.id} value={e.id}>{e.reference}</option>)}
          </select></label>
          <button type="button" style={button} disabled={disabled||!sourceId} onClick={()=>void reviewPriorQuote()}>Review original approved quote</button>
          {sourceQuote?.quote&&<><p>Original {sourceQuote.inquiry.reference} · {sourceQuote.inquiry.headcount} guests · {money(sourceQuote.quote.subtotalCents)} historical subtotal.</p>
            {sourceQuote.quote.lines.map((line,index)=><p key={index}>{line.quantity} × {line.item} · {money(line.unitCents)} each · {laneName[line.lane]}</p>)}
            <label><input type="checkbox" checked={sourceReviewed} disabled={disabled} onChange={e=>setSourceReviewed(e.target.checked)}/> I reviewed this historical quote; the new inquiry requires its own current approval.</label>
            <button type="button" style={button} disabled={disabled||!sourceReviewed} onClick={()=>applyPriorQuote(false)}>Use item names and prep lanes only</button>
            <button type="button" style={button} disabled={disabled||!sourceReviewed} onClick={()=>applyPriorQuote(true)}>Reuse historical prices as editable draft</button>
          </>}
        </section></details>}
        <FoodTruckCateringMenuDraft key={selected.inquiry.id} tenant={tenant} headcount={selected.inquiry.headcount} disabled={disabled} addLines={lines=>{
          if(disabled||lock.current)return false;
          const onlyBlank=rows.length===1&&!rows[0].item&&!rows[0].quantity&&!rows[0].unitCents;
          const current=onlyBlank?[]:rows;if(current.length+lines.length>20)return false;
          setRows([...current,...lines.map(l=>({...l,quantity:String(l.quantity),unitCents:String(l.unitCents)}))]);setApproved(false);return true;
        }}/>
        <FoodTruckCateringTimeField name="prepDueAt" label="Prep deadline (UTC)" disabled={disabled} serviceUtc={selected.inquiry.serviceAt} onChange={()=>setApproved(false)}/>
        {Array.from({length:rowCount},(_,i)=><fieldset key={i} style={{...panel,margin:0}}>
          <legend>Quote line {i+1}</legend>
          <label style={label}>Prep item<input style={field} name={'item'+i} value={rows[i].item} onChange={e=>editRow(i,{item:e.target.value})} maxLength={60} required disabled={disabled}/></label>
          <label style={label}>Prep lane<select style={field} name={'lane'+i} value={rows[i].lane} onChange={e=>editRow(i,{lane:e.target.value as FoodCateringLine['lane']})} required disabled={disabled}>{Object.entries(laneName).map(([value,name])=><option key={value} value={value}>{name}</option>)}</select></label>
          <label style={label}>Quantity<input style={field} name={'quantity'+i} value={rows[i].quantity} onChange={e=>editRow(i,{quantity:e.target.value})} inputMode="numeric" required disabled={disabled}/></label>
          <PortionPlanner key={selected.inquiry.id+':'+i} headcount={selected.inquiry.headcount} line={i+1} disabled={disabled} apply={value=>editRow(i,{quantity:value})}/>
          <label style={label}>Price each (cents)<input style={field} name={'unitCents'+i} value={rows[i].unitCents} onChange={e=>editRow(i,{unitCents:e.target.value})} inputMode="numeric" required disabled={disabled}/></label>
          <SalePricePlanner key={selected.inquiry.id+':price:'+i} item={rows[i].item} quantity={rows[i].quantity} line={i+1} disabled={disabled} apply={value=>editRow(i,{unitCents:value})}/>
        </fieldset>)}
        <button type="button" style={button} disabled={disabled||rowCount>=20} onClick={()=>{setRows(old=>[...old,blankQuote()]);setApproved(false);}}>Add quote line</button>
        {rowCount>1&&<button type="button" style={button} disabled={disabled} onClick={()=>{setRows(old=>old.slice(0,-1));setApproved(false);}}>Remove last line</button>}
        <section aria-label="Review planned catering portions and amounts" style={panel}>
          <strong>Review planned portions and quote subtotal</strong>
          {draftTotal===null?<p>Complete every line before reviewing the quote.</p>:<><strong>{money(draftTotal)} subtotal before tax or fees</strong>
            {Object.entries(laneName).map(([lane,name])=>{const items=draftLines.filter(l=>l.lane===lane);return items.length>0&&<div key={lane}><strong>{name}: {items.reduce((sum,l)=>sum+l.quantity,0)} planned portions</strong><ul>{items.map((l,i)=><li key={i}>{l.quantity} × {l.item} · {money(l.quantity*l.unitCents)}</li>)}</ul></div>;})}
            <p>Portions are production quantities, not guest counts, stock reservations or an amount due.</p></>}
        </section>
        <label><input name="approve" type="checkbox" checked={approved} onChange={e=>setApproved(e.target.checked)} required disabled={disabled}/> Confirm internal approval. The quote cannot be edited after saving.</label>
        <button style={button} disabled={disabled||draftTotal===null||draftTotal<1||draftTotal>100000000}>Approve quote and freeze prep brief</button>
      </form>}
      {selected.quote&&selected.withdrawal&&<section aria-label="Withdrawn catering quote" style={panel}><h4>Quote withdrawn internally</h4>
        <p>Original quote {selected.quote.requestId} - {money(selected.quote.subtotalCents)} - approved {time(selected.quote.approvedAt)} remains retained. Withdrawal recorded {time(selected.withdrawal.recordedAt)}.</p>
        <p>Do not issue this quote or prepare it. Previously printed or sent copies are not recalled, and no refund or cancellation message was sent.</p></section>}
      {selected.quote&&!selected.withdrawal&&<section aria-label="Approved catering quote">
        <h4>Approved catering quote</h4>
        <details><summary>Withdraw an uncommitted quote</summary><form aria-label="Withdraw uncommitted catering quote" style={panel} onSubmit={withdrawQuote}>
          <p>Only before downstream acceptance, cost, deposit planning or prep work. The original approved amount is retained. This does not cancel an external reservation, refund, or notify anyone.</p>
          <label style={label}>Withdrawal reason<select style={field} name="reason" required disabled={disabled}><option value="">Choose reason</option><option value="customer_withdrew">Customer withdrew</option><option value="service_changed">Service details changed</option><option value="capacity_unavailable">Capacity unavailable</option><option value="quote_not_proceeding">Not proceeding</option></select></label>
          <label><input type="checkbox" name="confirmed" required disabled={disabled}/> I confirm no external commitment or payment was received, and no prep work should proceed.</label>
          <button style={button} disabled={disabled}>Record internal quote withdrawal</button>
        </form></details>

        <FoodTruckCateringQuoteDocument key={JSON.stringify([selected.inquiry,selected.quote])} tenant={tenant} source={selected} disabled={disabled}/>
        {selected.costPlanAvailable&&<FoodTruckCateringCostPlan key={'cost-'+selected.quote.requestId} tenant={tenant} inquiry={selected.inquiry.id} quote={selected.quote.requestId}/>}
        {selected.depositPlanAvailable&&<FoodTruckCateringDepositPlan key={'deposit-'+selected.quote.requestId} tenant={tenant}
          inquiry={selected.inquiry.id} quote={selected.quote.requestId} subtotal={selected.quote.subtotalCents}/>}
        <p>Approved {time(selected.quote.approvedAt)} · Quote subtotal {money(selected.quote.subtotalCents)} before tax or fees</p>
        <ul>{selected.quote.lines.map((line,i)=><li key={i}>{line.quantity} × {line.item} · {money(line.unitCents)} each</li>)}</ul>
        {selected.witnessedAcceptanceAvailable&&<FoodTruckCateringWitnessedAcceptance key={'witness-'+selected.quote.requestId}
          tenant={tenant} inquiry={selected.inquiry.id} quote={selected.quote.requestId}
          subtotal={selected.quote.subtotalCents} approvedAt={selected.quote.approvedAt}/>}
        {selected.witnessedAcceptanceAvailable&&<FoodTruckCateringInvoiceDraft key={JSON.stringify([tenant,selected.inquiry,selected.quote])}
          tenant={tenant} source={selected} disabled={disabled}/>}
      </section>}
      {selected.prepBrief&&<section aria-label="Catering prep brief" ref={prepHeading} tabIndex={-1}>
        <h4>Catering prep brief</h4>
        <p>Prep due {time(selected.prepBrief.dueAt)}</p>
        <ul>{selected.prepBrief.lines.map((line,i)=><li key={i}>{laneName[line.lane]}: {line.quantity} × {line.item}</li>)}</ul>
        <p>Planning only. These items were not added to a station kitchen queue.</p>
        {selected.quote&&<FoodTruckCateringReadiness key={JSON.stringify([tenant,selected.inquiry.id,selected.quote.requestId])} tenant={tenant}
          inquiry={selected.inquiry.id} quote={selected.quote.requestId}/>}
      </section>}
    </article>}
  </section>;
}
