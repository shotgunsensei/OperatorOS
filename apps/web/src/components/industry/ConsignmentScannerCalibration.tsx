'use client';
import {useState,useRef} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
import {consignmentLabelDocument,consignmentWideCode128LabelDocument,stockTagBarcode} from './consignment-label';
const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
type Format='standard'|'thermal'|'wide128';
type Trial={code:string;format:Format;createdAt:string};
type Observation={matched:boolean;readAt:string;inputLength:number;suffix:'enter'|'manual'};
function download(data:string,name:string,mime:string){
 const url=URL.createObjectURL(new Blob([data],{type:mime})),a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);try{a.click();}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
}
export default function ConsignmentScannerCalibration({tenantId}:{tenantId:string}){
 const [format,setFormat]=useState<Format>('thermal'),[trial,setTrial]=useState<Trial|null>(null),[value,setValue]=useState(''),[observations,setObservations]=useState<Observation[]>([]),[measured,setMeasured]=useState(''),[physical,setPhysical]=useState(false),[error,setError]=useState('');const input=useRef<HTMLInputElement>(null);
 const active=()=>getActiveTenantId()===tenantId;
 const passes=observations.filter(o=>o.matched&&o.suffix==='enter').length,allPass=observations.length>=3&&observations.every(o=>o.matched&&o.suffix==='enter');
 function reset(next:Format){setFormat(next);setTrial(null);setValue('');setMeasured('');setPhysical(false);setObservations([]);setError('');}
 function prepare(){
  if(!active())return;const code='CAL-'+Array.from(crypto.getRandomValues(new Uint8Array(6)),n=>n.toString(16).padStart(2,'0')).join('').toUpperCase();const barcode=stockTagBarcode(code);
  if(!barcode)return;const title='CALIBRATION ONLY / NOT STOCK',caption='Never attach to an item or scan at checkout';
  const html=format==='wide128'?consignmentWideCode128LabelDocument(title,code,caption):consignmentLabelDocument(title,code,caption,format);
  if(!html){setError('This calibration tag does not fit the selected format.');return;}
  // Include the known physical rule separately; the real barcode renderer retains its quiet zones and module width.
  const withRuler=html.replace('</article>','<small>Measure this 25.4 mm / 1 inch rule at actual size:</small><svg xmlns="http://www.w3.org/2000/svg" width="25.4mm" height="4mm" viewBox="0 0 25.4 4" aria-label="25.4 mm ruler"><path d="M0 2H25.4M0 0V4M25.4 0V4" stroke="#000" stroke-width=".2" fill="none"/></svg></article>');
  setTrial({code,format,createdAt:new Date().toISOString()});setValue('');setObservations([]);setPhysical(false);setMeasured('');setError('');
  download(withRuler,'non-stock-scanner-calibration-'+format+'.html','text/html;charset=utf-8');input.current?.focus();
 }
 function observe(suffix:Observation['suffix']){
  if(!trial||!active()||!value||observations.length>=10)return;
  // No loose normalization: prefixes, spaces, wrong check characters and casing are actual failures.
  setObservations(old=>[...old,{matched:value===trial.code,readAt:new Date().toISOString(),inputLength:value.length,suffix}]);setValue('');input.current?.focus();
 }
 const mm=Number(measured),scaleOk=/^\d{1,2}(?:\.\d{1,2})?$/.test(measured)&&mm>=25.1&&mm<=25.7;
 return <details style={panel}><summary>Printer and scanner readiness · physical calibration</summary><p>Use a disposable non-stock test label and the same printer, paper and keyboard-wedge scanner used at your counter. Printing, entering text and this browser observation do not prove device identity or actual hardware acceptance by themselves.</p>
 <label>Actual print format<select value={format} onChange={e=>reset(e.target.value as Format)}><option value="thermal">4 × 2-inch Code 39</option><option value="standard">Standard Code 39</option><option value="wide128">Wide Code 128</option></select></label><button type="button" style={buttonStyles.secondary} onClick={prepare} disabled={!active()}>Download unique disposable test label</button>
 {trial&&<section style={panel}><p>Print at 100% actual size, then scan the physical test label into this field three times using your scanner's Enter suffix. This never opens inventory or submits a transaction.</p><label>Scan calibration label<input ref={input} value={value} autoComplete="off" maxLength={96} disabled={observations.length>=10} onChange={e=>setValue(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();observe('enter');}}}/></label><button type="button" style={buttonStyles.secondary} disabled={!value||observations.length>=10} onClick={()=>observe('manual')}>Check entered characters manually (not scanner acceptance)</button>
 <ul>{observations.map((r,i)=><li key={i}>Trial {i+1}: {r.matched?'exact characters':'mismatched characters'} · {r.suffix==='enter'?'Enter ended input':'manual check'} · {r.inputLength} characters</li>)}</ul>
 <label>Measured printed rule length (mm)<input value={measured} inputMode="decimal" onChange={e=>{setMeasured(e.target.value);setPhysical(false);}}/></label>
 <label><input type="checkbox" checked={physical} disabled={!allPass||!scaleOk} onChange={e=>setPhysical(e.target.checked)}/> I physically printed at 100%, measured the actual rule, scanned the paper label three or more times, and verified alignment and quiet zones.</label>
 <p role="status">{physical&&allPass&&scaleOk?'Operator attested local print/scan calibration.':'Pending physical acceptance · '+passes+' exact Enter-terminated observations.'}</p>
 <button type="button" style={buttonStyles.secondary} disabled={!physical||!allPass||!scaleOk||!active()} onClick={()=>download(JSON.stringify({kind:'local_print_scan_observation_v1',format:trial.format,preparedAt:trial.createdAt,observations,measuredMillimeters:mm,operatorAttestedPhysical:true,deviceIdentityVerified:false,productionAcceptanceVerified:false},null,2),'local-print-scan-observations.json','application/json')}>Download local physical observation report</button></section>}
 {error&&<p role="alert">{error}</p>}</details>;
}
