'use client';

import { useEffect,useRef,useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { buttonStyles, cardStyle, semantic } from '@/lib/design-tokens';
import { StopCrewDesk, StopActuals, actualsComplete, briefsFor } from './StopCrewDesk';
import FoodTruckRegister from './FoodTruckRegister';
import FoodTruckShiftWorkboard from './FoodTruckShiftWorkboard';
import type {FoodKitchenLane} from '@/lib/auth';
import FoodTruckKitchen from './FoodTruckKitchen';
import FoodTruckCatering from './FoodTruckCatering';
import FoodTruckPickupCapacity from './FoodTruckPickupCapacity';
import FoodTruckStopPrepBatch from './FoodTruckStopPrepBatch';
import FoodTruckStopSeries from './FoodTruckStopSeries';
import FoodTruckMultiStopPrep from './FoodTruckMultiStopPrep';
import FoodTruckCrewWorkToday from './FoodTruckCrewWorkToday';
import FoodTruckServiceDay from './FoodTruckServiceDay';
import FoodTruckDayBriefings from './FoodTruckDayBriefings';
import FoodTruckStopPrepReadyBatch from './FoodTruckStopPrepReadyBatch';
import FoodTruckUpcomingStopMenus from './FoodTruckUpcomingStopMenus';
import FoodTruckStopComparison from './FoodTruckStopComparison';
import FoodTruckStopRegisterLedger from './FoodTruckStopRegisterLedger';
import { useIndustryRecords } from './useIndustryRecords';

type Row = ReturnType<typeof useIndustryRecords>['records'][number];
const slug = 'food-truck-ops';
const css = {
  shell: { display: 'grid', gap: 18 },
  panel: { ...cardStyle, padding: 'clamp(12px, 3vw, 20px)', display: 'grid', gap: 14, alignContent: 'start' },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))', gap: 16, alignItems: 'start' },
  fields: { display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 140px), 1fr))' },
  label: { display: 'grid', gap: 4, fontWeight: 600, fontSize: 13 },
  input: { width: '100%', minHeight: 38, boxSizing: 'border-box', padding: '7px 9px', color: semantic.text, background: semantic.bg, border: '1px solid ' + semantic.border, borderRadius: 6 },
  small: { color: semantic.textMuted, margin: 0, overflowWrap: 'anywhere' },
  pills: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' },
  chip: { border: '1px solid ' + semantic.border, borderRadius: 16, padding: '4px 9px', fontSize: 12 },
  row: { padding: '10px 0', borderBottom: '1px solid ' + semantic.border, display: 'grid', gap: 7 },
} satisfies Record<string, CSSProperties>;

const deskButton={...buttonStyles.secondary,minHeight:48,border:'1px solid #6d7c87',background:'#233341',color:'#f5f8fb',fontWeight:750,whiteSpace:'normal'} satisfies CSSProperties;
const deskActive={...deskButton,background:'#ffbf6b',color:'#17202a',border:'1px solid #d89443'} satisfies CSSProperties;
const eventName: Record<string, string> = { planned: 'Planned', prepping: 'In prep', serving: 'Serving', closed: 'Closed', cancelled: 'Cancelled' };
const prepName: Record<string, string> = { pending: 'To prep', blocked: 'Blocked', ready: 'Packed and ready' };
const text = (data: FormData, key: string) => String(data.get(key) ?? '').trim();
const str = (row: Row, key: string) => String(row.data[key] ?? '');
const stop = (event: FormEvent<HTMLFormElement>) => {
  event.preventDefault();
  return new FormData(event.currentTarget);
};
function Field({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return <label className={className} style={css.label}>{label}{children}</label>;
}

export default function FoodTruckOperations({ tenantId, canWrite }: { tenantId: string; canWrite: boolean }) {
  const store = useIndustryRecords(slug, tenantId, canWrite);
  const { records, loading, error, working, reload } = store;
  const [desk,setDesk]=useState<'schedule'|'register'|'kitchen'|'catering'>('schedule');
  const [registerFocus,setRegisterFocus]=useState<{stationId:string;history:boolean}|undefined>();
  const [kitchenFocus,setKitchenFocus]=useState<FoodKitchenLane|undefined>();
  const registerOpen=desk==='register',kitchenOpen=desk==='kitchen';
  const [eventId, setEventId] = useState('');
  // A confirmed stop outcome may select its history row, but never discard
  // a newer explicit filter or stop choice made while that write was pending.
  const stopNavigation=useRef(0);
  const [newStop, setNewStop] = useState(false);
  const [returnSource,setReturnSource]=useState<{id:string;title:string;date:string;start:string;location:string}|null>(null);
  const [planError,setPlanError]=useState('');
  const returnDate=useRef<HTMLInputElement>(null);
  useEffect(()=>{if(newStop&&returnSource)returnDate.current?.focus();},[newStop,returnSource]);
  const [stopView,setStopView] = useState<'active'|'blocked'|'history'|'missingActuals'>('active');

  const [addPrep, setAddPrep] = useState(false);
  const [prepTemplate,setPrepTemplate]=useState<{source:Row;destination:string}|null>(null);
  const [prepTemplateId,setPrepTemplateId]=useState('');
  const [prepError,setPrepError]=useState('');
  const [editingStop, setEditingStop] = useState(false);
  const stops = records.filter(row => row.kind === 'service_event').sort((a, b) => (str(a, 'date') + str(a, 'startTime')).localeCompare(str(b, 'date') + str(b, 'startTime')));
  const active = stops.filter(row => row.status !== 'closed' && row.status !== 'cancelled');
  const now = new Date();
  const today = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
  const blockedByStop = new Map<string, number>();
  for (const row of records) if (row.kind === 'prep_item' && row.status === 'blocked' && typeof row.data.eventId === 'string') {
    const stopId = row.data.eventId;
    blockedByStop.set(stopId, (blockedByStop.get(stopId) ?? 0) + 1);
  }
  const priority = (row: Row) => {
    const date = str(row, 'date');
    if (date === today && row.status === 'serving') return 0;
    if (date === today) return 1;
    if (date > today) return 2;
    return 3;
  };
  const actualsByStop = new Map(records.filter(row => row.kind === 'event_actuals').map(row => [row.data.eventId,row]));
  const needsActuals = (row:Row) => row.status === 'closed' && !actualsComplete(actualsByStop.get(row.id));
  const view = stopView === 'missingActuals' && !store.canManage ? 'active' : stopView;
  const visible = view === 'history' ? stops : view === 'missingActuals'
    ? stops.filter(needsActuals).reverse()
    : active.filter(row => view !== 'blocked' || blockedByStop.has(row.id)).sort((a, b) => priority(a) - priority(b));
  const selected = visible.find(row => row.id === eventId) ?? visible[0];
  const ready = !loading && !working;
  const prep = selected ? records.filter(row => row.kind === 'prep_item' && row.data.eventId === selected.id) : [];
  const prepared = prep.filter(item => item.status === 'ready').length;
  const blocked = prep.filter(item => item.status === 'blocked').length;
  const allowPrep = selected?.status === 'planned' || selected?.status === 'prepping';
  const priorStops=new Map(stops.filter(row=>selected&&row.id!==selected.id&&row.status!=='cancelled'&&str(row,'date')<str(selected,'date')&&
    str(row,'location').trim().toLocaleLowerCase()===str(selected,'location').trim().toLocaleLowerCase()).map(row=>[row.id,row]));
  const priorPrep=records.filter(row=>row.kind==='prep_item'&&priorStops.has(str(row,'eventId')));
  const template=prepTemplate&&selected&&prepTemplate.destination===selected.id?prepTemplate.source:null;


  function exportRunSheet() {
    if (!selected) return;
    const lines = [
      selected.title, eventName[selected.status],
      str(selected, 'date') + ' ' + str(selected, 'startTime') + ' (local)',
      'Location: ' + str(selected, 'location'), 'Crew lead: ' + str(selected, 'lead'),
      'Stop planning note: ' + (str(selected, 'brief') || 'None recorded'),
      ...briefsFor(records, selected.id).slice(0,1).map(b => 'Published crew brief, edition '+str(b,'revision')+': '+str(b,'instructions')), '',
      'PREP SHEET',
      ...(prep.length ? prep.map(row =>
        row.title + ' — ' + str(row, 'quantity') + ' ' + str(row, 'unit') + ' — ' +
        str(row, 'assignedTo') + ' — ' + prepName[row.status] +
        (row.data.handoff ? ' — ' + str(row, 'handoff') : '')) : ['No prep lines recorded.']),
    ];
    if (selected.status === 'closed') lines.push('', 'SERVICE RECAP',
      'Orders served: ' + str(selected, 'ordersServed'), str(selected, 'closeout'));
    const url = URL.createObjectURL(new Blob([lines.join('\n') + '\n'], { type: 'text/plain;charset=utf-8' }));
    const download = document.createElement('a');
    download.href = url;
    download.download = 'food-truck-run-sheet-' + str(selected, 'date') + '.txt';
    document.body.append(download);
    try { download.click(); } finally { download.remove(); setTimeout(() => URL.revokeObjectURL(url), 1_000); }
  }

  async function addEvent(event: FormEvent<HTMLFormElement>) {
    const f = stop(event);
    if(!ready||!canWrite||store.refreshRequired)return;
    setPlanError('');
    const data={date:text(f,'date'),startTime:text(f,'start'),location:text(f,'location'),lead:text(f,'lead'),brief:text(f,'brief'),ordersServed:null,closeout:''};
    const title=text(f,'name');
    if(returnSource){
      if(f.get('reviewed')!=='on'||data.date<=returnSource.date||data.date<today){setPlanError('Choose a new service date after the original stop and review the current crew and location.');return;}
      if(active.some(row=>str(row,'date')===data.date&&str(row,'startTime')===data.startTime&&str(row,'location').trim().toLocaleLowerCase()===data.location.toLocaleLowerCase())){
        setPlanError('An active stop already uses that date, time and location. Review it before planning another.');return;
      }
    }
    try {
      const saved = await store.create({kind:'service_event',title,status:'planned',data},row=>row.kind==='service_event'&&row.status==='planned'&&row.title===title&&
        Object.entries(data).every(([key,value])=>row.data[key]===value));
      setEventId(saved.id);
      setEdit('');
      setEditingStop(false);
      setNewStop(false);setReturnSource(null);
      setStopView('active');

    } catch { /* The workspace keeps the entered data and reports the failed save. */ }
  }

  const [edit, setEdit] = useState('');
  const [reassign,setReassign]=useState<{taskId:string;version:number;stopId:string;owner:string}|null>(null);
  const [reassignOwner,setReassignOwner]=useState('');
  const [reassignmentNotice,setReassignmentNotice]=useState('');
  const handoffOwners=[...new Set([selected?str(selected,'lead'):'',...prep.map(row=>str(row,'assignedTo'))].map(owner=>owner.trim()).filter(Boolean))];
  async function reassignPrep(event:FormEvent<HTMLFormElement>,row:Row){
    event.preventDefault();
    const owner=reassignOwner.trim(),original=reassign;
    if(!original||!selected||!allowPrep||!ready||!canWrite||!store.canManage||store.refreshRequired||
      original.taskId!==row.id||original.version!==row.version||original.stopId!==selected.id||
      row.data.eventId!==selected.id||!['pending','blocked'].includes(row.status)||
      str(row,'assignedTo')!==original.owner||!owner||owner.length>100||owner===original.owner)return;
    const exact=records.find(current=>current.id===row.id&&current.version===original.version&&current.status===row.status);
    if(!exact)return;
    const next={...exact.data,assignedTo:owner};
    setReassignmentNotice('');
    try{
      await store.update(exact,{data:next},saved=>saved.id===exact.id&&saved.kind==='prep_item'&&
        saved.version===exact.version+1&&saved.title===exact.title&&saved.status===exact.status&&
        Object.entries(next).every(([key,value])=>saved.data[key]===value));
      setReassign(null);setReassignOwner('');
      setReassignmentNotice(exact.title+' reassigned to '+owner+'. Prep outcome and existing handoff remain unchanged.');
    }catch{/* Keep the exact proposed owner until the signed record is confirmed or refreshed. */}
  }
  async function addPrepItem(event: FormEvent<HTMLFormElement>) {
    const f = stop(event);
    if(!selected||!allowPrep||!ready||!canWrite||store.refreshRequired)return;
    setPrepError('');
    const title=text(f,'item'),data={eventId:selected.id,quantity:Number(text(f,'quantity')),unit:text(f,'unit'),assignedTo:text(f,'assignedTo'),handoff:text(f,'handoff')};
    if(template){
      if(f.get('reviewed')!=='on'||!priorPrep.some(row=>row.id===template.id&&row.version===template.version)){
        setPrepError('Original prep task changed. Choose the current source and review again.');return;
      }
      if(prep.some(row=>row.title.trim().toLocaleLowerCase()===title.toLocaleLowerCase()&&str(row,'unit')===data.unit)){
        setPrepError('This stop already has a prep task with that name and unit. Review the existing task before adding a second.');return;
      }
    }
    try {
      await store.create({kind:'prep_item',title,status:'pending',data},row=>row.kind==='prep_item'&&row.status==='pending'&&row.title===title&&
        Object.entries(data).every(([key,value])=>row.data[key]===value));
      setAddPrep(false);setPrepTemplate(null);setPrepTemplateId('');
    } catch { /* Keep form open. */ }
  }
  async function progress(status: string) {
    if (!selected) return;
    const navigation=stopNavigation.current;
    try {
      await store.update(selected, { status });
      if (status === 'cancelled' && navigation===stopNavigation.current) { setEventId(selected.id); setStopView('history'); }
    } catch { /* Shared record operation reports error. */ }
  }
  async function quickPrepOutcome(row:Row,status:'ready'|'pending'){
    if(!ready||!canWrite||!allowPrep||!selected||store.refreshRequired||row.kind!=='prep_item'||row.data.eventId!==selected.id||
      (status==='ready'?row.status!=='pending':row.status!=='ready'))return;
    const exact=records.find(current=>current.id===row.id&&current.version===row.version&&current.status===row.status);
    if(!exact)return;
    try{
      await store.update(exact,{status},saved=>saved.id===exact.id&&saved.kind==='prep_item'&&saved.status===status&&saved.version===exact.version+1&&
        saved.title===exact.title&&Object.entries(exact.data).every(([key,value])=>saved.data[key]===value));
    }catch{/* Keep current visible state; shared signed record operation reports failure and requires refresh as appropriate. */}
  }
  async function savePrep(event: FormEvent<HTMLFormElement>, row: Row) {
    const f = stop(event);
    try {
      await store.update(row, { status: text(f, 'state'), data: { ...row.data, quantity: Number(text(f, 'quantity')), unit: text(f, 'unit'), assignedTo: text(f, 'assignedTo'), handoff: text(f, 'handoff') } });
      setEdit('');
    } catch { /* Keep form open. */ }
  }
  async function editStop(event: FormEvent<HTMLFormElement>) {
    const f = stop(event);
    if (!selected) return;
    try {
      await store.update(selected, { title: text(f, 'name'), data: { ...selected.data, date: text(f, 'date'), startTime: text(f, 'start'), location: text(f, 'location'), lead: text(f, 'lead'), brief: text(f, 'brief') } });
      setEditingStop(false);
    } catch { /* Keep the stop details for correction. */ }
  }
  async function closeService(event: FormEvent<HTMLFormElement>) {
    const f = stop(event);
    if (!selected) return;
    const navigation=stopNavigation.current;
    try {
      await store.update(selected, { status: 'closed', data: { ...selected.data, ordersServed: Number(text(f, 'orders')), closeout: text(f, 'notes') } });
      if(navigation===stopNavigation.current){setEventId(selected.id);setStopView('history');}
    } catch { /* Do not clear unconfirmed closeout. */ }
  }

  return <section aria-label="Food Truck Operations" style={css.shell}>
    <style>{`
      @media (max-width: 600px) {
        .ft-new-stop .ft-plan-fields { grid-template-columns: repeat(2,minmax(0,1fr)) !important }
        .ft-new-stop .ft-plan-fields label { min-width: 0 }
        .ft-new-stop .ft-plan-wide { grid-column: 1 / -1 }
        .ft-new-stop input,.ft-new-stop textarea,.ft-new-stop button { min-height: 44px !important; min-width: 0 }
        .ft-new-stop input,.ft-new-stop textarea { font-size: 16px }
      }
    `}</style>
    <header style={{...css.panel,color:'#f5f8fb',border:'1px solid #52616d',borderTop:'3px solid #ffbf6b',background:'linear-gradient(90deg,#0b131df5,#101a24cc),url(/app-brand/food-truck-ops-hero.webp) center/cover'}}>
      <div style={{display:'flex',alignItems:'center',gap:12,minWidth:0}}><span aria-hidden="true" style={{width:48,height:48,flexShrink:0,background:"url(/app-brand/food-truck-ops-mark.svg) center/contain no-repeat"}}/><div style={{minWidth:0}}><small style={{color:'#ffbf6b',fontWeight:900,letterSpacing:'.12em'}}>FOOD TRUCK OPS / CREW WORKSPACE</small><h2 style={{margin:'4px 0',fontSize:'clamp(24px,4vw,36px)'}}>{registerOpen?'Counter service':kitchenOpen?'Kitchen service':desk==='catering'?'Private catering':'Today’s run sheet'}</h2><p style={{margin:0}}>Choose the native work area for this shift.</p></div></div>
      <div style={css.pills}>{loading?<span style={css.chip}>Checking stops</span>:error?<span style={css.chip}>Stop status unavailable</span>:<><span style={css.chip}>{active.length} active {active.length === 1 ? 'stop' : 'stops'} in this view</span>
        <span style={css.chip}>{active.filter(row => row.status === 'serving').length} serving</span></>}</div>
      <div role="group" aria-label="Food truck work areas" style={{...css.fields,gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,125px),1fr))'}}>
        <button type="button" style={registerOpen?deskActive:deskButton} aria-expanded={registerOpen}
          onClick={()=>{setRegisterFocus(undefined);setDesk(registerOpen?'schedule':'register');}}>{registerOpen?'Back to stop schedule':'Open register'}</button>
        {canWrite && <button type="button" style={kitchenOpen?deskActive:deskButton} aria-expanded={kitchenOpen}
          onClick={()=>{setKitchenFocus(undefined);setDesk(kitchenOpen?'schedule':'kitchen');}}>{kitchenOpen?'Close kitchen':'Open kitchen'}</button>}
        {canWrite&&store.canManage&&<button type="button" style={desk==='catering'?deskActive:deskButton} aria-expanded={desk==='catering'}
          onClick={()=>setDesk(desk==='catering'?'schedule':'catering')}>{desk==='catering'?'Close catering':'Open private catering'}</button>}
        {((registerOpen&&registerFocus)||(kitchenOpen&&kitchenFocus))&&<button type="button" style={deskButton} onClick={()=>setDesk('schedule')}>Back to shift workboard</button>}
        {desk==='schedule' && canWrite && <button type="button" style={newStop?deskActive:deskButton} disabled={!ready} aria-expanded={newStop} onClick={() => {setReturnSource(null);setPlanError('');setNewStop(value => !value);}}>{newStop ? 'Hide new stop' : 'Plan a stop'}</button>}
        <button type="button" style={deskButton} disabled={loading||working} onClick={reload}>Refresh</button>
      </div>
    </header>

    {canWrite&&<div hidden={desk!=='schedule'}><FoodTruckShiftWorkboard key={tenantId} tenant={tenantId} canManage={store.canManage}
      onRegister={(stationId,history)=>{setRegisterFocus({stationId,history});setDesk('register');}} onKitchen={lane=>{setKitchenFocus(lane);setDesk('kitchen');}}/></div>}
    {desk==='catering'&&canWrite&&store.canManage ? <FoodTruckCatering key={tenantId} tenant={tenantId}/> : registerOpen ? <FoodTruckRegister key={tenantId} tenantId={tenantId} canWrite={canWrite} canManage={store.canManage} initialStationId={registerFocus?.stationId} focusHistory={registerFocus?.history}/> : kitchenOpen&&canWrite ?
      <FoodTruckKitchen key={tenantId} tenant={tenantId} canManage={store.canManage} initialLane={kitchenFocus}/> : <>
    {(error || store.mutationError) && <p role="alert">{error || store.mutationError}</p>}
    {loading && <p role="status">Loading the run sheet…</p>}
    {canWrite&&store.canManage&&<FoodTruckStopSeries tenant={tenantId} stop={selected} disabled={!ready||store.refreshRequired} onSaved={reload}/>}
    {canWrite&&store.canManage&&<FoodTruckMultiStopPrep tenant={tenantId} stops={stops} disabled={!ready||store.refreshRequired} onSaved={reload}/>}
    {canWrite&&<FoodTruckServiceDay key={tenantId+':service-day'} tenant={tenantId} today={today} records={records} store={store} disabled={!ready||!!error||store.refreshRequired}/>}
    {canWrite&&<FoodTruckDayBriefings key={tenantId+':day-briefings'} tenant={tenantId} today={today} records={records} store={store} disabled={!ready||!!error||store.refreshRequired}/>}
    {canWrite&&<FoodTruckCrewWorkToday tenant={tenantId} today={today} records={records} store={store} disabled={!ready||store.refreshRequired}/>}
    {canWrite&&store.canManage&&<FoodTruckUpcomingStopMenus key={tenantId+':next-service-menus'} tenant={tenantId}/>}
    {canWrite&&store.canManage&&<FoodTruckStopComparison key={tenantId+':close-comparison'} tenant={tenantId}/>}

    {canWrite && newStop && <form key={returnSource?.id??'new-stop'} className="ft-new-stop" aria-label="Plan a stop" onSubmit={addEvent} style={css.panel}>
      <h2 style={{ margin: 0 }}>{returnSource?'Plan a return stop':'New service stop'}</h2>
      {returnSource&&<p>Using the name, location and local start time from {returnSource.title} on {returnSource.date}. Choose the new date and crew lead. No prep readiness, pickup capacity, menu binding, past orders, or actuals are carried over.</p>}
      {planError&&<p role="alert">{planError}</p>}
      <div className="ft-plan-fields" style={css.fields}>
        <Field className="ft-plan-wide" label="Event name"><input name="name" required minLength={2} maxLength={160} style={css.input} defaultValue={returnSource?.title??''} placeholder="Friday food truck rodeo" /></Field>
        <Field label="Service date"><input ref={returnDate} name="date" required type="date" style={css.input} /></Field>
        <Field label="Local start time"><input name="start" required type="time" style={css.input} defaultValue={returnSource?.start??''} /></Field>
        <Field className="ft-plan-wide" label="Venue or service location"><input name="location" required maxLength={160} style={css.input} defaultValue={returnSource?.location??''} /></Field>
        <Field className="ft-plan-wide" label="Crew lead"><input name="lead" required maxLength={100} style={css.input} /></Field>
      </div>
      <Field label="Planning note (optional; publish separately on the crew board)"><textarea name="brief" maxLength={700} style={css.input} placeholder="Load-in, menu changes, or who has the keys" /></Field>
      {returnSource&&<label><input name="reviewed" type="checkbox" required/> I reviewed the new service date, location, time and crew lead.</label>}
      <div><button disabled={!ready||store.refreshRequired} style={buttonStyles.primary}>Save planned stop</button></div>
    </form>}

    <div style={css.grid}>
      <section style={css.panel} aria-label="Stop schedule">
        <header style={css.pills}><h2 style={{ margin: 0, flexGrow: 1 }}>Stop schedule</h2>
          <label style={css.label}>Show stops<select style={css.input} value={view} onChange={event => {
            const next=event.target.value;
            stopNavigation.current++;
            setStopView(next==='history'||next==='blocked'||next==='missingActuals'?next:'active');
            setAddPrep(false);setPrepTemplate(null);setPrepTemplateId('');setPrepError(''); setEdit(''); setEditingStop(false);
          }}><option value="active">Active · today first</option><option value="blocked">Blocked prep</option><option value="history">All stops and history</option>{store.canManage&&<option value="missingActuals">Closed stops needing actuals</option>}</select></label>
        </header>
        {!loading && visible.length === 0 && <p style={css.small}>{view==='history' ? 'No service stops recorded.' : view==='missingActuals' ? 'No closed stops are missing manager actuals.' : view==='blocked' ? 'No blocked prep recorded for active stops in this view.' : 'No active stops. Plan a stop or open history.'}</p>}
        {visible.map(row => <button type="button" key={row.id} aria-pressed={row.id === selected?.id} style={{ ...buttonStyles.secondary, textAlign: 'left', display: 'grid', gap: 4, padding: 12, borderColor: row.id === selected?.id ? '#db8f49' : semantic.border }} onClick={() => { stopNavigation.current++;setEventId(row.id); setAddPrep(false);setPrepTemplate(null);setPrepTemplateId('');setPrepError(''); setEdit(''); setEditingStop(false); }}>
          <strong>{row.title}</strong><span>{str(row, 'date')} · {str(row, 'startTime')} local · {eventName[row.status]}</span>
          <span style={css.small}>{str(row, 'location')}</span>
          {store.canManage&&needsActuals(row)&&<span style={css.chip}>{actualsByStop.has(row.id)?'Manager actuals incomplete':'Manager actuals missing'}</span>}
          {!!blockedByStop.get(row.id) && <span style={css.chip}>{blockedByStop.get(row.id)} blocked prep</span>}
        </button>)}
      </section>

      {selected && <section key={selected.id} style={css.panel} aria-label="Selected stop run sheet">
        <header><p style={css.small}>{eventName[selected.status]} · {str(selected, 'date')}</p><h2 style={{ margin: '3px 0' }}>{selected.title}</h2>
          <p style={css.small}>{str(selected, 'location')} · Crew lead: {str(selected, 'lead')}</p></header>
        {selected.data.brief && <p style={css.small}>Planning note: {str(selected, 'brief')}</p>}
        {canWrite&&ready&&!newStop&&selected.status!=='cancelled'&&<button type="button" style={deskButton} onClick={()=>{
          setReturnSource({id:selected.id,title:selected.title,date:str(selected,'date'),start:str(selected,'startTime'),location:str(selected,'location')});
          setPlanError('');setNewStop(true);
        }}>Plan return to this location</button>}
        <StopCrewDesk stop={selected} store={store} canWrite={canWrite} />
        <StopActuals stop={selected} store={store} canWrite={canWrite} />
        <FoodTruckPickupCapacity key={tenantId+':'+selected.id+':'+selected.version} tenant={tenantId} stop={selected.id}
          canManage={canWrite&&store.canManage}/>
        {selected.status==='closed'&&canWrite&&store.canManage&&
          <FoodTruckStopRegisterLedger key={tenantId+':'+selected.id} tenant={tenantId} stop={selected.id}/>}
        {canWrite && allowPrep && <div><button type="button" style={buttonStyles.secondary} aria-expanded={editingStop} disabled={!ready} onClick={() => setEditingStop(v => !v)}>{editingStop ? 'Hide stop changes' : 'Edit stop details'}</button></div>}
        {canWrite && allowPrep && editingStop && <form key={selected.version} aria-label="Edit stop details" onSubmit={editStop} style={css.row}>
          <div style={css.fields}>
            <Field label="Event name"><input name="name" required minLength={2} maxLength={160} defaultValue={selected.title} style={css.input} /></Field>
            <Field label="Service date"><input name="date" required type="date" defaultValue={str(selected, 'date')} style={css.input} /></Field>
            <Field label="Local start time"><input name="start" required type="time" defaultValue={str(selected, 'startTime')} style={css.input} /></Field>
            <Field label="Venue or service location"><input name="location" required maxLength={160} defaultValue={str(selected, 'location')} style={css.input} /></Field>
            <Field label="Crew lead"><input name="lead" required maxLength={100} defaultValue={str(selected, 'lead')} style={css.input} /></Field>
          </div>
          <Field label="Planning note (optional; does not change the published edition)"><textarea name="brief" maxLength={700} defaultValue={str(selected, 'brief')} style={css.input} /></Field>
          <div><button disabled={!ready} style={buttonStyles.primary}>Save stop changes</button></div>
        </form>}
        <div style={css.pills}>
          <span style={css.chip}>{prepared}/{prep.length} ready</span>
          <button type="button" style={buttonStyles.secondary} onClick={exportRunSheet}>Download run sheet</button>
          {blocked > 0 && <strong role="status">{blocked} blocked</strong>}
          {canWrite && allowPrep && <button type="button" style={buttonStyles.secondary} aria-expanded={addPrep} onClick={() => {setPrepTemplate(null);setPrepError('');setAddPrep(v => !v);}} disabled={!ready}>{addPrep ? 'Hide prep form' : 'Add prep item'}</button>}
        </div>
        {canWrite&&allowPrep&&!addPrep&&priorPrep.length>0&&<section style={css.row} aria-label="Reuse prior stop prep">
          <h4 style={{margin:0}}>Reuse a prep task from this venue</h4>
          <p style={css.small}>Copy only the planned task name, quantity and unit. Assign today’s crew and check the quantity before saving a new pending task.</p>
          <Field label="Prior prep task"><select style={css.input} value={prepTemplateId} onChange={event=>setPrepTemplateId(event.target.value)}>
            <option value="">Choose a prior task</option>{priorPrep.map(row=><option key={row.id} value={row.id}>{row.title} · {str(row,'quantity')} {str(row,'unit')} · {str(priorStops.get(str(row,'eventId'))!,'date')}</option>)}
          </select></Field>
          <button type="button" style={deskButton} disabled={!ready||store.refreshRequired||!priorPrep.some(row=>row.id===prepTemplateId)} onClick={()=>{
            const source=priorPrep.find(row=>row.id===prepTemplateId);
            if(source&&selected){setPrepTemplate({source,destination:selected.id});setPrepError('');setAddPrep(true);}
          }}>Use prior task as draft</button>
        </section>}
        {canWrite && allowPrep && addPrep && <form key={template?.id??'manual-prep'} aria-label="Add prep item" style={css.row} onSubmit={addPrepItem}>
          {prepError&&<p role="alert">{prepError}</p>}{template&&<p>Draft from {template.title}. Old owner, notes and readiness are not copied.</p>}
          <div style={css.fields}>
            <Field label="Item or task"><input name="item" minLength={2} maxLength={160} required style={css.input} defaultValue={template?.title??''} /></Field>
            <Field label="Prep quantity"><input name="quantity" type="number" min={1} max={1000000} step={1} required style={css.input} defaultValue={template?str(template,'quantity'):''} /></Field>
            <Field label="Unit"><input name="unit" required maxLength={32} style={css.input} defaultValue={template?str(template,'unit'):''} placeholder="portions, tubs, cases" /></Field>
            <Field label="Crew owner"><input name="assignedTo" required maxLength={100} style={css.input} /></Field>
          </div>
          <Field label="Handoff (optional)"><textarea name="handoff" maxLength={700} style={css.input} /></Field>
          {template&&<label><input type="checkbox" name="reviewed" required/> I reviewed the current task quantity and crew assignment.</label>}
          <div><button style={buttonStyles.primary} disabled={!ready||store.refreshRequired}>Save prep item</button></div>
        </form>}
        {canWrite&&store.canManage&&<FoodTruckStopPrepBatch key={tenantId+':prep-batch:'+selected.id} stop={selected} disabled={!ready||store.refreshRequired} onSaved={reload}/>}
        {canWrite&&store.canManage&&<FoodTruckStopPrepReadyBatch key={tenantId+':prep-ready-batch:'+selected.id} stop={selected} rows={prep} disabled={!ready||store.refreshRequired} onSaved={reload}/>}

        {reassignmentNotice&&<p role="status">{reassignmentNotice}</p>}
        {prep.length === 0 && <p style={css.small}>No prep lines yet. Add at least one before opening service.</p>}
        {prep.map(row => <article key={row.id} style={css.row}>
          <strong>{row.title} · {str(row, 'quantity')} {str(row, 'unit')}</strong>
          <p style={css.small}>{str(row, 'assignedTo')} · {prepName[row.status]}</p>
          {row.data.handoff && <p style={css.small}>{str(row, 'handoff')}</p>}
          {canWrite&&store.canManage&&allowPrep&&['pending','blocked'].includes(row.status)&&edit!==row.id&&(
            reassign?.taskId===row.id&&reassign.stopId===selected.id?<form aria-label={'Reassign prep owner for '+row.title} onSubmit={event=>void reassignPrep(event,row)} style={css.row}>
              <strong>Current owner: {reassign.owner}</strong>
              <p style={css.small}>Transfer this outstanding prep task to the crew member taking responsibility. The quantity, existing handoff and {prepName[row.status].toLowerCase()} outcome will not change. This is an internal task assignment, not an account invitation.</p>
              <div style={css.pills}>{handoffOwners.filter(owner=>owner!==reassign.owner).map(owner=><button key={owner} type="button" style={deskButton} aria-pressed={reassignOwner===owner}
                onClick={()=>setReassignOwner(owner)} disabled={!ready||store.refreshRequired||reassign.version!==row.version}>{owner}</button>)}</div>
              <Field label="New prep owner"><input value={reassignOwner} onChange={event=>setReassignOwner(event.target.value)} maxLength={100} required style={css.input}/></Field>
              {reassign.version!==row.version&&<p role="alert">This task changed while reviewing the handoff. Cancel and reopen the current task.</p>}
              <div style={css.pills}><button type="submit" style={{...buttonStyles.primary,minHeight:46}} disabled={!ready||store.refreshRequired||reassign.version!==row.version||!reassignOwner.trim()||reassignOwner.trim()===reassign.owner}>Confirm prep owner handoff</button>
                <button type="button" style={deskButton} onClick={()=>{setReassign(null);setReassignOwner('');}}>Cancel handoff</button></div>
            </form>:<button type="button" style={deskButton} disabled={!ready||store.refreshRequired}
              onClick={()=>{setEdit('');setReassignmentNotice('');setReassign({taskId:row.id,version:row.version,stopId:selected.id,owner:str(row,'assignedTo')});setReassignOwner('');}}>Hand off {row.title} to another crew member</button>
          )}
          {canWrite && allowPrep && (edit === row.id ? <form key={row.version} aria-label={'Update ' + row.title} onSubmit={e => void savePrep(e, row)} style={css.row}>
            <Field label="Prep outcome"><select name="state" defaultValue={row.status} style={css.input}>{Object.entries(prepName).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></Field>
            <div style={css.fields}>
              <Field label="Quantity"><input name="quantity" type="number" min={1} max={1000000} step={1} defaultValue={str(row, 'quantity')} required style={css.input} /></Field>
              <Field label="Unit"><input name="unit" defaultValue={str(row, 'unit')} required maxLength={32} style={css.input} /></Field>
              <Field label="Crew owner"><input name="assignedTo" defaultValue={str(row, 'assignedTo')} required maxLength={100} style={css.input} /></Field>
            </div>
            <Field label="Crew handoff (required if blocked)"><textarea name="handoff" defaultValue={str(row, 'handoff')} maxLength={700} style={css.input} /></Field>
            <div style={css.pills}><button style={buttonStyles.primary} disabled={!ready}>Save prep outcome</button><button type="button" style={buttonStyles.secondary} onClick={() => setEdit('')}>Cancel</button></div>
          </form> : <div style={css.pills}>
            {row.status==='pending'&&<button type="button" style={{...buttonStyles.primary,minHeight:46}} disabled={!ready||store.refreshRequired}
              aria-label={'Mark '+row.title+' physically packed and ready'} onClick={()=>void quickPrepOutcome(row,'ready')}>Physically packed and ready</button>}
            {row.status==='ready'&&<button type="button" style={{...buttonStyles.secondary,minHeight:46}} disabled={!ready||store.refreshRequired}
              aria-label={'Return '+row.title+' to prep'} onClick={()=>void quickPrepOutcome(row,'pending')}>Return to prep</button>}
            <button type="button" style={{...buttonStyles.secondary,minHeight:46}} disabled={!ready} onClick={() => {setReassign(null);setEdit(row.id);}}>Update {row.title}</button>
          </div>)}
        </article>)}
        {canWrite && <div style={css.pills}>
          {selected.status === 'planned' && <button type="button" disabled={!ready} style={buttonStyles.primary} onClick={() => void progress('prepping')}>Start prep</button>}
          {selected.status === 'prepping' && <button type="button" disabled={!ready || prep.length === 0 || prepared !== prep.length} style={buttonStyles.primary} onClick={() => void progress('serving')}>Open service</button>}
          {allowPrep && <button type="button" disabled={!ready} style={buttonStyles.secondary} onClick={() => { if (window.confirm('Record this stop as cancelled? Its prep and brief will remain in history.')) void progress('cancelled'); }}>Cancel stop</button>}
        </div>}
        {selected.status === 'prepping' && (prep.length === 0 || prepared !== prep.length) && <p style={css.small}>Add prep lines and mark each ready to open service.</p>}
        {canWrite && selected.status === 'serving' && <form aria-label="Close service" style={css.row} onSubmit={closeService}>
          <h3 style={{ margin: 0 }}>Close service</h3>
          <Field label="Actual orders served"><input name="orders" required type="number" min={0} max={1000000} step={1} style={css.input} /></Field>
          <Field label="Closeout note for the crew"><textarea name="notes" required maxLength={700} style={css.input} placeholder="Stock to replenish, issues, or no exceptions" /></Field>
          <p style={css.small}>This crew closeout records orders and notes. After closing, managers can add actual sales and direct costs separately.</p>
          <div><button disabled={!ready} style={buttonStyles.primary}>Record closeout</button></div>
        </form>}
        {selected.status === 'closed' && <aside style={css.row}><strong>Service recap: {str(selected, 'ordersServed')} orders</strong><p style={css.small}>{str(selected, 'closeout')}</p></aside>}
      </section>}
    </div>
    </>}
  </section>;
}
