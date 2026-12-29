'use client';
import {useEffect,useRef,useState} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';

type Detected={rawValue?:string;format?:string};
type Code39Detector={detect:(source:HTMLVideoElement)=>Promise<Detected[]>};
type DetectorClass={new(options:{formats:string[]}):Code39Detector;getSupportedFormats:()=>Promise<string[]>};
const detectorClass=()=> (window as unknown as {BarcodeDetector?:DetectorClass}).BarcodeDetector;
const usableTag=(v:unknown,format?:string):v is string=>typeof v==='string'&&v.trim()===v&&(format==='code_39'?/^[0-9A-Z. $/+%\-]{1,32}$/.test(v):format==='code_128'&&/^[\x20-\x7e]{1,48}$/.test(v));
/** Optional local-only Code 39 or Code 128 camera lookup. No uploads, microphone, silent inventory write or provider. */
export default function ConsignmentCameraScan({tenantId,disabled,onTag}:{tenantId:string;disabled:boolean;onTag:(tag:string)=>void}){
 const [open,setOpen]=useState(false),[message,setMessage]=useState('');const video=useRef<HTMLVideoElement>(null),stream=useRef<MediaStream|null>(null),generation=useRef(0),timer=useRef<number|null>(null),watchdog=useRef<number|null>(null),callback=useRef(onTag),blocked=useRef(disabled);
 callback.current=onTag;blocked.current=disabled;
 function stop(){generation.current++;if(timer.current!==null)window.clearTimeout(timer.current);timer.current=null;if(watchdog.current!==null)window.clearTimeout(watchdog.current);watchdog.current=null;stream.current?.getTracks().forEach(t=>t.stop());stream.current=null;if(video.current)video.current.srcObject=null;}
 useEffect(()=>{const visibility=()=>{if(document.hidden){stop();setOpen(false);}};document.addEventListener('visibilitychange',visibility);return ()=>{document.removeEventListener('visibilitychange',visibility);stop();};},[]);
 useEffect(()=>{if(disabled){stop();setOpen(false);}},[disabled]);
 useEffect(()=>()=>stop(),[tenantId]);
 async function start(){if(blocked.current||open||getActiveTenantId()!==tenantId)return;stop();const token=generation.current;const valid=()=>generation.current===token&&!blocked.current&&getActiveTenantId()===tenantId&&!document.hidden;setMessage('');const Constructor=detectorClass();
  if(!Constructor||!navigator.mediaDevices?.getUserMedia||!window.isSecureContext){setMessage('This browser cannot scan Code 39 or Code 128 with its camera. Use the manual or keyboard scanner field.');return;}
  setOpen(true);try{const formats=await Constructor.getSupportedFormats();if(!valid())return;const supported=['code_39','code_128'].filter(f=>formats.includes(f));if(!supported.length)throw Error('Code 39 or Code 128 camera decoding is not supported by this browser. Use the manual or keyboard scanner field.');const detector=new Constructor({formats:supported});
   const acquired=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:'environment'},width:{ideal:1280},height:{ideal:720}}});if(!valid()){acquired.getTracks().forEach(t=>t.stop());return;}stream.current=acquired;if(!video.current)throw Error('Camera preview unavailable.');video.current.srcObject=acquired;await video.current.play();if(!valid()){if(generation.current===token){stop();setOpen(false);}return;}
   watchdog.current=window.setTimeout(()=>{if(generation.current===token){stop();setOpen(false);setMessage('Camera scan timed out. Try again or enter the tag manually.');}},60000);
   let last='',count=0;const began=Date.now();async function frame(){if(!valid()){if(generation.current===token){stop();setOpen(false);}return;}try{if(Date.now()-began>60000)throw Error('Camera scan timed out. Try again or enter the tag manually.');const target=video.current;if(!target)throw Error('Camera preview unavailable.');if(target.readyState>=2){const detections=await detector.detect(target);if(!valid()){if(generation.current===token){stop();setOpen(false);}return;}const tags=detections.filter(l=>supported.includes(String(l.format))&&usableTag(l.rawValue,l.format));if(detections.length===1&&tags.length===1){const tag=tags[0].rawValue!,identity=tags[0].format+':'+tag;count=last===identity?count+1:1;last=identity;if(count>=2){stop();setOpen(false);setMessage('Camera tag captured. Review the exact lookup before recording any change.');callback.current(tag);return;}}else{last='';count=0;if(detections.length>1)setMessage('More than one barcode detected. Isolate one tag.');}}timer.current=window.setTimeout(()=>void frame(),180);}catch(e){if(valid()){stop();setOpen(false);setMessage(e instanceof Error?e.message:'Camera scan failed. Use manual entry.');}}}void frame();
  }catch(e){if(valid()){stop();setOpen(false);setMessage(e instanceof Error&&e.message.includes('Code 39')?e.message:'Camera unavailable or permission denied. Use the manual or keyboard scanner field.');}}
 }
 return <section aria-label="Camera barcode lookup" style={{...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0}}><button type="button" style={buttonStyles.secondary} disabled={disabled||open} onClick={()=>void start()}>Scan tag with camera</button><video ref={video} hidden={!open} playsInline muted autoPlay aria-label="Local barcode camera preview" style={{width:'100%',maxHeight:240,objectFit:'contain',display:open?'block':'none'}}/>{open&&<><small>Hold one Code 39 or Code 128 barcode in view. Images stay on this device.</small><button type="button" style={buttonStyles.secondary} onClick={()=>{stop();setOpen(false);setMessage('Camera stopped.');}}>Stop camera scan</button></>}{message&&<p role="status">{message}</p>}</section>;
}
