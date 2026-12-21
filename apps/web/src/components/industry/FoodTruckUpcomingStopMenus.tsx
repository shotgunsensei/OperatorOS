'use client';

import {useEffect,useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodRegisterStation,type FoodPickupMenuReview} from '@/lib/auth';
import type {UpcomingStopMenus,UpcomingStopMenuStatus} from '@/lib/food-upcoming-stop-menus';
import FoodTruckPickupMenu from './FoodTruckPickupMenu';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';

const pane={...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
const field={width:'100%',boxSizing:'border-box',minHeight:44,background:semantic.bg,color:semantic.text} satisfies CSSProperties;
const messages:Record<UpcomingStopMenuStatus,string>={
  reviewed:'Reviewed menu covers the whole window.',unreviewed:'One published version fits, but it has not been reviewed.',
  awaiting_review:'No manager review was recorded.',plan_changed:'Stop date or version changed. Review a new pickup plan first.',
  paused:'Pickup plan paused.',plan_unavailable:'No matching pickup plan is available.',ambiguous_time:'A local boundary is ambiguous or missing.',
  ended:'The reviewed window ended.',review_window_closed:'The window began before a matching review.',
  schedule_changed:'Published edition or window no longer matches the prior review.',no_single_menu:'More than one edition or no edition covers the whole window.',
  overlapping_review:'Another active reviewed stop overlaps at this station. No edition is presented as ready.',
};
const utc=(v:string)=>v.slice(0,16).replace('T',' ')+' UTC';
type Entry=UpcomingStopMenus['entries'][number];
type Show='all'|'ready'|'attention'|'reviewed';
type DateRange={from:string;to:string};
const validDay=(value:string)=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&
  new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
const normalize=(value:string)=>value.normalize('NFD').replace(/\p{M}/gu,'').trim().toLowerCase();
const day=(n:number)=>new Date(Date.now()+n*86_400_000).toISOString().slice(0,10);

export default function FoodTruckUpcomingStopMenus({tenant}:{tenant:string}){
  const [stations,setStations]=useState<FoodRegisterStation[]|null>(null),[after,setAfter]=useState<string|null>(null);
  const [station,setStation]=useState(''),[from,setFrom]=useState(()=>day(0)),[to,setTo]=useState(()=>day(13));
  const [report,setReport]=useState<UpcomingStopMenus|null>(null),[show,setShow]=useState<Show>('all');
  const [search,setSearch]=useState('');
  const searchField=useRef<HTMLInputElement>(null);
  const [editing,setEditing]=useState<{stopId:string;preloaded?:FoodPickupMenuReview}|null>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const request=useRef<AbortController|null>(null),working=useRef(false);
  const [previousRange,setPreviousRange]=useState<DateRange|null>(null);
  const heading=useRef<HTMLHeadingElement>(null),focusReport=useRef(false);
  useEffect(()=>()=>request.current?.abort(),[tenant]);
  useEffect(()=>{
    if(report&&focusReport.current){focusReport.current=false;heading.current?.focus();}
  },[report]);
  const run=async(work:()=>Promise<void>)=>{
    if(working.current)return;
    working.current=true;setBusy(true);setError('');
    try{await work();}catch(e){setError(e instanceof Error?e.message:'This station menu comparison could not be verified.');}
    finally{working.current=false;setBusy(false);}
  };
  const fetchStations=(cursor?:string)=>run(async()=>{
    const r=await api.stations(tenant,cursor);
    setStations(old=>cursor?[...(old??[]),...r.stations]:r.stations);setAfter(r.nextCursor);
  });
  const load=async(range:DateRange={from,to})=>{
    setReport(null);setEditing(null);request.current?.abort();
    const ac=new AbortController();request.current=ac;
    if(getActiveTenantId()!==tenant)throw new Error('Reselect the organization before comparing menus.');
    const r=await api.upcomingStopMenus(tenant,station,range.from,range.to,ac.signal);
    if(ac.signal.aborted)return;
    if(getActiveTenantId()!==tenant||r.stationId!==station||r.from!==range.from||r.to!==range.to)
      throw new Error('The review no longer matches this station and date range.');
    const stopIds=new Set<string>();
    if(!Array.isArray(r.entries)||r.entries.length>12||r.entries.some(row=>{
      if(!row||typeof row.stopId!=='string'||!row.stopId.trim()||stopIds.has(row.stopId))return true;
      stopIds.add(row.stopId);return false;
    }))throw new Error('This comparison has conflicting or unverified stop identities. Compare station menus again.');
    setReport(r);
  };
  const clear=()=>{request.current?.abort();setReport(null);setEditing(null);setShow('all');setSearch('');setPreviousRange(null);focusReport.current=false;};
  function changeRange(range:DateRange){
    if(editing||working.current||!station)return;
    focusReport.current=true;
    setFrom(range.from);setTo(range.to);
    void run(()=>load(range));
  }
  function compareDay(value:string){
    if(editing||working.current||!report||!validDay(value)||value<report.from||value>report.to||report.from===report.to)return;
    setPreviousRange({from:report.from,to:report.to});
    changeRange({from:value,to:value});
  }
  function submit(e:FormEvent<HTMLFormElement>){e.preventDefault();if(station)void run(load);}
  // Use the server’s station-local service order, not a device-local re-sort.
  const entries=report?.entries??[];
  function reviewable(row:Entry){
    return row.status==='unreviewed'&&!!row.window&&!!row.candidateMenuId&&Number.isSafeInteger(row.planRevision)&&
      row.planRevision>0;
  }
  const group=(row:Entry):Exclude<Show,'all'>=>row.status==='reviewed'?'reviewed':reviewable(row)?'ready':'attention';
  const ready=entries.filter(row=>group(row)==='ready');
  const reviewed=entries.filter(row=>group(row)==='reviewed').length;
  const query=normalize(search).split(/\s+/u).filter(Boolean);
  const shown=entries.filter(row=>{
    if(show!=='all'&&group(row)!==show)return false;
    const label=normalize([row.title,row.date,row.menu?.label??''].join(' '));
    return query.every(word=>label.includes(word));
  });
  // A filter changes only the list, never the currently open review.
  const visible=entries.filter(row=>shown.includes(row)||row.stopId===editing?.stopId);
  const next=shown.find(reviewable);
  function openReview(row:Entry|undefined){
    if(!report||!row||!reviewable(row)||!row.window||!row.candidateMenuId||editing||working.current)return;
    const {stopId,planRevision,window,candidateMenuId}=row;
    const stationId=report.stationId;
    void run(async()=>{
      request.current?.abort();
      const ac=new AbortController();request.current=ac;
      try{
        const current=await api.reviewStopPickupMenu(tenant,stopId,stationId,ac.signal);
        if(ac.signal.aborted)return;
        if(current.status!=='candidate'||current.menu?.id!==candidateMenuId||current.planRevision!==planRevision||
          current.windowStart!==window.start||current.windowEnd!==window.end){
          throw new Error('This stop changed before review. Compare station menus again.');
        }
        setEditing({stopId,preloaded:current});
      }catch(e){
        if(ac.signal.aborted)return;
        setReport(null);setEditing(null);throw e;
      }
    });
  }
  return <details><summary>Upcoming service menus</summary>
    <section aria-label="Upcoming service menus" style={pane}>
      <p>Compare existing station pickup plans by service date. This does not change register pricing, menus or held tickets.</p>
      {error&&<p role="alert">{error}</p>}
      {!stations&&<button type="button" style={button} disabled={busy} onClick={()=>void fetchStations()}>Load stations for menu comparison</button>}
      {stations&&<form aria-label="Compare upcoming menus" onSubmit={submit} style={{display:'grid',gap:6}}>
        <label>Menu comparison station<select style={field} required value={station} disabled={busy} onChange={e=>{clear();setStation(e.target.value);}}>
          <option value="">Choose station</option>{stations.map(row=><option key={row.id} value={row.id}>{row.label}</option>)}
        </select></label>
        <label>First station-local service date<input style={field} type="date" required value={from} disabled={busy} onChange={e=>{clear();setFrom(e.target.value);}}/></label>
        <label>Last station-local service date<input style={field} type="date" required value={to} disabled={busy} onChange={e=>{clear();setTo(e.target.value);}}/></label>
        <button type="submit" style={button} disabled={busy||!station}>Compare station menus</button>
      </form>}
      {after&&<button type="button" style={button} disabled={busy} onClick={()=>void fetchStations(after)}>More stations</button>}
      {previousRange&&<button type="button" style={button} disabled={busy||!!editing} onClick={()=>{
        if(working.current||editing)return;
        setPreviousRange(null);changeRange(previousRange);
      }}>Restore previous menu date range</button>}
      {report&&<>
        <h4 ref={heading} tabIndex={-1}>{report.stationLabel}</h4>
        {report.truncated&&<p>Showing the first 12 matching plans. Narrow the dates to inspect the rest.</p>}
        {!!entries.length&&<div style={{display:'grid',gap:6}}>
          <label>Find a loaded stop or menu<input ref={searchField} type="search" style={field} value={search}
            onChange={e=>setSearch(e.target.value)}/></label>
          {search&&<button type="button" style={button} onClick={()=>{setSearch('');searchField.current?.focus();}}>Clear stop search</button>}
          {query.length>0&&<p role="status">{shown.length} of {entries.length} loaded stops match.</p>}
        </div>}
        {!!entries.length&&<label>Show stops<select style={field} value={show} onChange={e=>setShow(e.target.value as Show)}>
          <option value="all">All loaded stops ({entries.length})</option>
          <option value="ready">Ready to review ({ready.length})</option>
          <option value="attention">Needs attention ({entries.length-ready.length-reviewed})</option>
          <option value="reviewed">Already reviewed ({reviewed})</option>
        </select></label>}
        {next&&!editing&&(show==='all'||show==='ready')&&<div>
          <button type="button" style={button} disabled={busy} onClick={()=>openReview(next)}>Check next menu to review</button>
          <p>First reviewable stop in these results: {next.title}. Checking does not confirm or publish it.</p>
        </div>}
        {!report.entries.length&&<p>No active stops with pickup plans for this station in those dates.</p>}
        {!!entries.length&&!shown.length&&<p>No loaded stops match this view.</p>}
        {visible.map(row=><article key={row.stopId} style={pane}>
          <h5>{row.title}</h5><p>{row.date} · {row.localStart} local ({row.timezone}) · Plan revision {row.planRevision}</p>
          <p>{messages[row.status]}</p>
          {row.window&&<p>Exact pickup window {utc(row.window.start)} to {utc(row.window.end)}</p>}
          {row.menu&&<p>{row.menu.label} · {row.menu.itemCount} items · Edition <code>{row.menu.id}</code></p>}
          {!row.menu&&row.priorReviewMenuId&&<p>Prior edition <code>{row.priorReviewMenuId}</code> (not current evidence)</p>}
          {report.from!==report.to&&validDay(row.date)&&row.date>=report.from&&row.date<=report.to&&
            <button type="button" style={button} disabled={busy||!!editing} onClick={()=>compareDay(row.date)}>Compare only {row.date}</button>}
          {reviewable(row)&&<button type="button" style={button} disabled={busy||!!editing} onClick={()=>openReview(row)}>
            Open menu review for {row.title}</button>}
          {editing?.stopId===row.stopId&&row.status==='unreviewed'&&<>
            {!shown.includes(row)&&<p>Current review stays open while filtered.</p>}
            <FoodTruckPickupMenu key={row.stopId+':'+row.planRevision}
              tenant={tenant} stop={row.stopId} station={station} revision={row.planRevision} initialReview={editing.preloaded} canManage
              onConfirmed={()=>void run(load)}/>
          </>}
        </article>)}
      </>}
    </section>
  </details>;
}
