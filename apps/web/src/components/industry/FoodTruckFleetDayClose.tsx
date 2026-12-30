'use client';
import {useCallback,useEffect,useMemo,useRef,useState,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodRegisterStation} from '@/lib/auth';
import {foodBusinessDayWindow} from '@operatoros/sdk/food-register-pricing';
import {stationCloseDayCsv,stationMoney,type StationCloseDay} from '@/lib/food-station-close-day';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import FoodTruckShiftDiscrepancy from './FoodTruckShiftDiscrepancy';
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
type Reviewed={id:string;label:string;report:StationCloseDay|null;csv:string|null};
const show=(v:string)=>v.replace('T',' ').replace(/\.\d{3}Z$/,' UTC');
export default function FoodTruckFleetDayClose({tenant,stations}:{tenant:string;stations:FoodRegisterStation[]}){
 const [day,setDay]=useState(()=>new Date().toISOString().slice(0,10)),[zone,setZone]=useState('UTC'),[selected,setSelected]=useState<string[]>([]),[rows,setRows]=useState<Reviewed[]>([]),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const [reviewLocks,setReviewLocks]=useState<Record<string,boolean>>({});
 const reviewLocked=Object.values(reviewLocks).some(Boolean);
 const reviewBusy=useCallback((drawer:string,active:boolean)=>setReviewLocks(old=>old[drawer]===active?old:{...old,[drawer]:active}),[]);
 const request=useRef<AbortController|null>(null),scope=stations.map(s=>s.id).sort().join(',');
 const range=useMemo(()=>zone.trim()?foodBusinessDayWindow(day,zone.trim()):null,[day,zone]);
 const candidates=stations.filter(s=>selected.includes(s.id));
 function invalidate(){request.current?.abort();request.current=null;setRows([]);setBusy(false);setNotice('');}
 useEffect(()=>{request.current?.abort();setRows([]);setBusy(false);setSelected([]);setNotice('');return()=>request.current?.abort();},[tenant,scope]);
 useEffect(()=>{const stop=()=>{if(document.hidden||!navigator.onLine){request.current?.abort();request.current=null;setBusy(false);setNotice('Refresh the original station selection while online.');}};window.addEventListener('offline',stop);document.addEventListener('visibilitychange',stop);return()=>{window.removeEventListener('offline',stop);document.removeEventListener('visibilitychange',stop);};},[]);
 async function review(e:FormEvent){
  e.preventDefault();if(busy||reviewLocked||!range||candidates.length<2||candidates.length>12||getActiveTenantId()!==tenant||!navigator.onLine||document.hidden)return;
  invalidate();const ctrl=new AbortController();request.current=ctrl;setBusy(true);
  const result:Reviewed[]=[];
  try{
   for(const s of candidates){
    try{
     const r=await api.stationDailyClose(tenant,s.id,day,ctrl.signal,zone.trim());
     if(ctrl.signal.aborted||getActiveTenantId()!==tenant||document.hidden||!navigator.onLine)throw Error('Scope changed');
     if(r.stationId!==s.id||r.start!==range.start||r.end!==range.end||r.localDay!==day||r.timezone!==range.timezone||!Array.isArray(r.sealed)||!Array.isArray(r.open)||!Array.isArray(r.unverified))throw Error('Wrong close evidence');
     const csv=stationCloseDayCsv(r,s.id,day,zone.trim());
     result.push({id:s.id,label:s.label,report:r,csv});
    }catch{if(ctrl.signal.aborted||getActiveTenantId()!==tenant||document.hidden||!navigator.onLine)throw Error('Scope changed');result.push({id:s.id,label:s.label,report:null,csv:null});}
   }
   // Never export a drawer twice even if malformed evidence identifies it in two stations.
   const drawers=result.flatMap(r=>r.csv&&r.report?r.report.sealed.map(d=>d.drawerId.toLowerCase()):[]);
   if(new Set(drawers).size!==drawers.length)throw Error('A drawer appeared at more than one station; comparison withheld.');
   if(!ctrl.signal.aborted){setRows(result);setNotice('Checked '+result.length+' selected stations independently. No cash or settlement changed.');}
  }catch(error){if(!ctrl.signal.aborted){setRows([]);setNotice(error instanceof Error?error.message:'Close review unavailable.');}}
  finally{if(request.current===ctrl){request.current=null;setBusy(false);}}
 }
 const exportable=rows.length>=2&&rows.length===candidates.length&&rows.every(r=>r.csv!==null);
 function download(){
  if(!exportable||reviewLocked||!range||getActiveTenantId()!==tenant||!navigator.onLine||document.hidden)return;
  const chunks=rows.map(r=>r.csv!.trimEnd().split('\r\n'));
  if(chunks.some(r=>r[0]!==chunks[0][0]))return;
  const csv=[chunks[0][0],...chunks.flatMap(r=>r.slice(1))].join('\r\n')+'\r\n';
  const href=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');
  a.href=href;a.download='fleet-sealed-cash-'+day+'-'+range.timezone.replace(/[^A-Za-z0-9_-]/g,'_')+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(href),1000);
 }
 return <details><summary>Multi-station daily close review</summary><section aria-label="Multi-station daily close review" style={{...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <p>Review one business day across selected register stations without switching the counter. Each station uses its own signed close evidence. Record each discrepancy against its original drawer. No cross-station variance offset or bank settlement.</p>
  <form onSubmit={e=>void review(e)} style={{display:'grid',gap:8,minWidth:0}}>
   <label>Fleet close date<input type="date" value={day} required disabled={busy||reviewLocked} onChange={e=>{invalidate();setDay(e.target.value);}}/></label>
   <label>Fleet business time zone<input value={zone} maxLength={64} required disabled={busy||reviewLocked} onChange={e=>{invalidate();setZone(e.target.value);}} placeholder="America/New_York"/></label>
   <div style={{display:'flex',gap:6,flexWrap:'wrap'}}>{['UTC','America/New_York','America/Chicago','America/Denver','America/Los_Angeles'].map(z=><button type="button" key={z} style={button} disabled={busy||reviewLocked} onClick={()=>{invalidate();setZone(z);}}>{z.split('/').at(-1)?.replaceAll('_',' ')}</button>)}</div>
   {range?<p>Reviewed UTC window: {show(range.start)} to {show(range.end)} (end excluded).</p>:<p role="alert">Choose a valid named time zone and exact calendar day.</p>}
   <fieldset disabled={busy||reviewLocked} style={{minWidth:0}}><legend>Stations for this close review ({selected.length}/12)</legend>
    {stations.map(s=><label key={s.id} style={{display:'flex',alignItems:'center',minHeight:44,gap:8}}><input type="checkbox" checked={selected.includes(s.id)} disabled={!selected.includes(s.id)&&selected.length>=12} onChange={e=>{invalidate();setSelected(old=>e.target.checked?[...old,s.id]:old.filter(id=>id!==s.id));}}/> {s.label}</label>)}
   </fieldset>
   <button style={button} disabled={busy||reviewLocked||!range||candidates.length<2||candidates.length>12}>Review selected station closes</button>
  </form>
  {notice&&<p role="status">{notice}</p>}{reviewLocked&&<p role="status">Finish or recover the original drawer review before changing the selected close window.</p>}
  {rows.map(r=><article key={r.id} style={{...cardStyle,padding:10,minWidth:0}} aria-label={'Close review '+r.label}><h4>{r.label}</h4>
   {r.csv&&r.report?<><p>{r.report.sealed.length} verified sealed · {r.report.open.length} open, not counted · checked {show(r.report.observedAt)}</p>
    <p>Counted {stationMoney(r.report.totals!.counted)} · expected {stationMoney(r.report.totals!.expected)}.</p>
    {r.report.sealed.filter(d=>d.variance!=='0').map(d=><div key={d.drawerId}><p>Drawer {d.drawerId} · discrepancy {stationMoney(d.variance)}</p><FoodTruckShiftDiscrepancy tenant={tenant} station={r.id} drawer={d.drawerId} stationSeal={d} onBusyChange={reviewBusy}/></div>)}
    {!r.report.sealed.some(d=>d.variance!=='0')&&<p>All verified drawer counts match.</p>}
   </>:<p role="status">No exportable sealed comparison for this station. {r.report?.status==='no_sealed_drawers'?'No sealed drawers.':r.report?.status==='too_many_drawers'?'Too many drawers.':'Exact close evidence unavailable or unverified.'} Review this station separately.</p>}
  </article>)}
  {rows.length>0&&<>{exportable?<button type="button" style={button} disabled={reviewLocked} onClick={download}>Download verified multi-station cash CSV</button>:<p>Combined export withheld: every selected station must supply verified sealed evidence. Open drawers are never included in amounts.</p>}</>}
 </section></details>;
}
