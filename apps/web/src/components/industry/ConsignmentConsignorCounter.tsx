'use client';
import {useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {IndustryRecord} from './useIndustryRecords';
const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
type Action='receive'|'batch'|'settlements'|'pickup';
const norm=(x:unknown)=>typeof x==='string'?x.trim().toLowerCase():'';
export default function ConsignmentConsignorCounter({tenantId,records,ready,canEdit,manager,onOpen}:{tenantId:string;records:IndustryRecord[];ready:boolean;canEdit:boolean;manager:boolean;onOpen:(party:IndustryRecord,action:Action)=>void}){
 const [query,setQuery]=useState(''),[pin,setPin]=useState<{id:string;version:number;title:string;reference:string;status:string}|null>(null),[error,setError]=useState('');
 const parties=records.filter(r=>r.tenantId===tenantId&&r.kind==='consignor'),needle=norm(query);
 const current=pin?parties.filter(r=>r.id===pin.id):[],party=current.length===1&&pin&&current[0].version===pin.version&&current[0].title===pin.title&&current[0].data.reference===pin.reference&&current[0].status===pin.status?current[0]:null;
 const candidates=needle?parties.filter(r=>norm(r.data.reference)===needle||norm(r.title).includes(needle)).slice(0,20):[];
 function choose(r:IndustryRecord){if(!ready||getActiveTenantId()!==tenantId||typeof r.data.reference!=='string')return;setPin({id:r.id,version:r.version,title:r.title,reference:r.data.reference,status:r.status});setError('');}
 function open(action:Action){if(!ready||getActiveTenantId()!==tenantId||!party||(action==='pickup'?(!manager||party.status!=='active'):action!=='settlements'&&(!canEdit||party.status!=='active'||action==='batch'&&!manager)))return;onOpen(party,action);}
 const today=new Date().toISOString().slice(0,10),agreements=party?records.filter(r=>r.tenantId===tenantId&&r.kind==='consignor_agreement'&&r.data.consignorId===party.id&&typeof r.data.effectiveOn==='string'&&r.data.effectiveOn<=today).sort((a,b)=>String(b.data.effectiveOn).localeCompare(String(a.data.effectiveOn))):[];
 const latest=agreements[0],ambiguous=latest&&agreements.filter(r=>r.data.effectiveOn===latest.data.effectiveOn).length!==1;
 const stock=party?records.filter(r=>r.tenantId===tenantId&&r.kind==='stock_item'&&r.data.consignorId===party.id):[];
 return <section style={panel} aria-label="Returning consignor counter"><h3>Returning consignor</h3><p>Find the exact customer reference before receiving another item, preparing a managed batch, or opening existing settlements. No agreement or funds are changed.</p>
 <label>Find consignor reference or name<input value={query} disabled={!ready} onChange={e=>{setQuery(e.target.value);setPin(null);setError('');}} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();const exact=parties.filter(r=>norm(r.data.reference)===needle);if(exact.length===1&&needle)choose(exact[0]);else setError('Choose one exact current consignor from the results.');}}}/></label>
 {candidates.map(r=><button key={r.id} type="button" style={buttonStyles.secondary} disabled={!ready} onClick={()=>choose(r)}>{r.title} · {String(r.data.reference)} · {r.status}</button>)}{needle&&!candidates.length&&<p>No matching current consignors.</p>}{error&&<p role="alert">{error}</p>}{pin&&!party&&<p role="alert">Original consignor details changed. Search and select the current record again.</p>}
 {party&&<article style={panel}><strong>{party.title} · {String(party.data.reference)}</strong><span>{party.status} · {stock.filter(r=>['received','on_floor','held'].includes(r.status)).length} current held/received/floor items · {stock.filter(r=>r.status==='withdrawn').length} awaiting pickup</span>
 {ambiguous?<p>Current agreement is ambiguous; review terms before intake.</p>:latest?<span>Recorded current split {Number(latest.data.consignorShareBps)/100}% effective {String(latest.data.effectiveOn)} (UTC)</span>:<p>No effective written split in current records. Any manual split must be reviewed at intake.</p>}
 <button style={buttonStyles.primary} type="button" disabled={!ready||!canEdit||party.status!=='active'||!!ambiguous} onClick={()=>open('receive')}>Receive another item for this consignor</button>
 {manager&&<button type="button" style={buttonStyles.secondary} disabled={!ready||!canEdit||party.status!=='active'||!!ambiguous} onClick={()=>open('batch')}>Prepare managed intake batch for this consignor</button>}
 {manager&&party.status==='active'&&<button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={!ready} onClick={()=>open('pickup')}>Retrieve actual pickup items for this consignor</button>}
 <button type="button" style={buttonStyles.secondary} disabled={!ready} onClick={()=>open('settlements')}>Open exact consignor settlements</button></article>}
 </section>;
}
