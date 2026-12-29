'use client';
import {useEffect,useRef,useState} from 'react';
import {GitCompareArrows} from 'lucide-react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {verifyReviewedScriptBlob} from '@/lib/scriptops-reviewed-download';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
type Version={versionNumber:number;contentSha256:string};
type Region={previousStart:number;previousCount:number;currentStart:number;currentCount:number};
type Summary={previousVersion:number;currentVersion:number;previousSha256:string;currentSha256:string;previousLines:number;currentLines:number;identical:boolean;precision:'line_changes'|'bounded_region';regions:Region[]};
const digest=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
export function ScriptOpsRevisionComparison({scriptId,currentVersion,currentSha256,content,versions}:{scriptId:string;currentVersion:number;currentSha256:string;content:string;versions:Version[]}){
 const {user,captureIdentity}=useAuth(),tenant=getActiveTenantId();const scope=JSON.stringify([tenant,user?.id,scriptId,currentVersion,currentSha256]);const current=useRef(scope);current.current=scope;
 const candidates=versions.filter(v=>Number.isSafeInteger(v.versionNumber)&&v.versionNumber>0&&v.versionNumber<currentVersion&&digest(v.contentSha256));
 const [previous,setPrevious]=useState(''),[busy,setBusy]=useState(false),[result,setResult]=useState<Summary>(),[error,setError]=useState('');const active=useRef<AbortController>();
 useEffect(()=>{const clear=()=>{active.current?.abort();active.current=undefined;setResult(undefined);setBusy(false);setError('');setPrevious('');};clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hide);return()=>{active.current?.abort();window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hide);};},[scope,user]);
 async function compare(){const old=candidates.find(v=>String(v.versionNumber)===previous);if(!old||!user||!tenant||active.current||!digest(currentSha256)||!Number.isSafeInteger(currentVersion))return;
  const controller=new AbortController(),ownsIdentity=captureIdentity(user),owns=()=>!controller.signal.aborted&&ownsIdentity()&&current.current===scope&&getActiveTenantId()===tenant&&document.visibilityState==='visible';active.current=controller;setBusy(true);setError('');setResult(undefined);
  try{
   if(!await verifyReviewedScriptBlob(new Blob([content]),currentSha256)||!owns())throw Error('The displayed current source could not be matched to its revision.');
   const q=new URLSearchParams({previousVersion:String(old.versionNumber),currentVersion:String(currentVersion),previousSha256:old.contentSha256,currentSha256});
   const response=await fetch('/api/modules/ninjamation/product/scripts/'+encodeURIComponent(scriptId)+'/revision-summary?'+q,{signal:controller.signal,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenant}}),r=await response.json();
   if(!owns())return;
   if(!response.ok||!response.headers.get('cache-control')?.includes('no-store')||r.scriptId!==scriptId||r.previousVersion!==old.versionNumber||r.currentVersion!==currentVersion||r.previousSha256!==old.contentSha256||r.currentSha256!==currentSha256||r.currentLines!==content.split('\n').length||!Number.isSafeInteger(r.previousLines)||r.previousLines<1||!['line_changes','bounded_region'].includes(r.precision)||typeof r.identical!=='boolean'||!Array.isArray(r.regions)||r.regions.length>300||r.regions.some((x:Region)=>![x.previousStart,x.previousCount,x.currentStart,x.currentCount].every(Number.isSafeInteger)||x.previousStart<1||x.currentStart<1||x.previousCount<0||x.currentCount<0||x.previousStart+x.previousCount>r.previousLines+1||x.currentStart+x.currentCount>r.currentLines+1)||r.identical!==(r.regions.length===0))throw Error('The exact revision comparison could not be verified. Reload the script.');
   setResult(r);
  }catch(e){if(owns())setError(e instanceof Error?e.message:'Exact comparison unavailable.');}finally{if(active.current===controller){active.current=undefined;setBusy(false);}}
 }
 if(!candidates.length)return null;
 const currentLines=content.split('\n');
 return <section aria-label="Review current script changes" style={{...cardStyle,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'}}>
  <h3 style={{display:'flex',alignItems:'center',gap:8,margin:0}}><GitCompareArrows size={20}/> Review current script changes</h3><p style={{margin:0,color:semantic.textMuted}}>Compare this exact current edition with a retained prior version before approving. Removed historical source is not exposed and nothing runs.</p>
  <label>Compare current v{currentVersion} with<select style={{width:'100%',minHeight:44}} value={previous} disabled={busy} onChange={e=>{setPrevious(e.target.value);setResult(undefined);setError('');}}><option value="">Choose retained revision</option>{candidates.map(v=><option key={v.versionNumber} value={v.versionNumber}>Revision {v.versionNumber}</option>)}</select></label>
  <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={!previous||busy||!user||!tenant} onClick={()=>void compare()}>Compare exact revision changes</button>{error&&<p role="alert">{error}</p>}
  {result&&<><p role="status">{result.identical?'Exact source bytes are identical.':result.precision==='bounded_region'?'Large revision: conservative changed region shown, not an exact line-level diff.':result.regions.length+' exact changed line regions found.'} This does not approve the script or establish endpoint safety.</p>
   <div style={{display:'flex',gap:8,flexWrap:'wrap'}}><span>Previous v{result.previousVersion}: {result.previousLines} lines</span><span>Current v{result.currentVersion}: {result.currentLines} lines</span></div>
   {result.regions.map((r,i)=><details key={i} style={{border:'1px solid #315579',borderRadius:8,padding:8}}><summary>Change {i+1}: {r.previousCount} prior lines / {r.currentCount} current lines (current line {r.currentStart})</summary>
    {r.currentCount>0?<><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:240,overflow:'auto',fontSize:12,background:'#081425',padding:8}}>{currentLines.slice(r.currentStart-1,r.currentStart-1+Math.min(r.currentCount,12)).map((line,j)=>`${r.currentStart+j}: ${line}`).join('\n')}</pre>{r.currentCount>12&&<p>First 12 current lines shown. See full current source above.</p>}</>:<p>Prior lines removed at this location. No historical source displayed.</p>}
   </details>)}
  </>}
 </section>;
}
