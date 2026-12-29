'use client';
import {useEffect,useRef,useState,type PointerEvent} from 'react';
import {buttonStyles,space} from '@/lib/design-tokens';
type Mark={x:number;y:number;note:string};
const clamp=(v:number)=>Math.min(100,Math.max(0,v));
const stack={display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const field={width:'100%',minHeight:44,boxSizing:'border-box' as const};
export function ConstructionPrivateProofMarkup({url,hash,authorize,onImageError}:{url:string;hash:string;authorize:()=>Promise<boolean>;onImageError:()=>void}){
 const image=useRef<HTMLImageElement>(null),alive=useRef(true),working=useRef(false);
 const [ratio,setRatio]=useState(1),[loaded,setLoaded]=useState(false),[open,setOpen]=useState(false),[marks,setMarks]=useState<Mark[]>([]),[x,setX]=useState(50),[y,setY]=useState(50),[note,setNote]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 function select(e:PointerEvent<HTMLImageElement>){if(!open||busy)return;const r=e.currentTarget.getBoundingClientRect();if(r.width&&r.height){setX(Math.round(clamp(100*(e.clientX-r.left)/r.width)));setY(Math.round(clamp(100*(e.clientY-r.top)/r.height)));}}
 function add(){if(!note.trim()||marks.length>=8||busy||!loaded)return;setMarks(old=>[...old,{x:clamp(x),y:clamp(y),note:note.trim().replace(/\s+/g,' ')}]);setNote('');setMessage('');}
 function clear(){setMarks([]);setNote('');setMessage('');}
 async function download(){
  const img=image.current;if(!loaded||!img||!marks.length||working.current)return;
  working.current=true;setBusy(true);setMessage('');let canvas:HTMLCanvasElement|undefined;
  try{
   if(!img.naturalWidth||!img.naturalHeight)throw Error('The original image is unavailable.');
   const scale=Math.min(1600/img.naturalWidth,1300/img.naturalHeight,Math.max(1,640/img.naturalWidth));
   const w=Math.max(1,Math.round(img.naturalWidth*scale)),h=Math.max(1,Math.round(img.naturalHeight*scale)),width=Math.max(640,w);
   canvas=document.createElement('canvas');canvas.width=width;canvas.height=h+marks.length*64+90;
   const ctx=canvas.getContext('2d');if(!ctx)throw Error('Image annotation is unavailable on this browser.');
   ctx.fillStyle='#10151d';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(img,0,0,w,h);
   ctx.font='bold 18px sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';
   marks.forEach((mark,i)=>{const px=Math.max(14,Math.min(w-14,mark.x*w/100)),py=Math.max(14,Math.min(h-14,mark.y*h/100));ctx.beginPath();ctx.arc(px,py,14,0,Math.PI*2);ctx.fillStyle='#b91c1c';ctx.fill();ctx.strokeStyle='#ffffff';ctx.lineWidth=2;ctx.stroke();ctx.fillStyle='#ffffff';ctx.fillText(String(i+1),px,py);});
   ctx.textAlign='left';ctx.textBaseline='top';ctx.fillStyle='#ffffff';ctx.font='bold 19px sans-serif';ctx.fillText('LOCAL ANNOTATED COPY - NOT ORIGINAL EVIDENCE',14,h+10);
   ctx.font='12px monospace';ctx.fillText('Original SHA-256: '+hash,14,h+36);
   ctx.font='16px sans-serif';
   marks.forEach((mark,i)=>{const prefix=(i+1)+'. '+mark.note;const lines:string[]=[];let line='';for(const ch of prefix){if(ctx.measureText(line+ch).width>width-30){lines.push(line);line='';}line+=ch;}if(line)lines.push(line);lines.slice(0,3).forEach((v,j)=>ctx.fillText(v,14,h+62+i*64+j*19));});
   const blob=await new Promise<Blob|null>(resolve=>canvas!.toBlob(resolve,'image/png'));
   if(!blob||blob.size>8*1024*1024)throw Error('The annotated copy exceeds the local export limit.');
   // Recheck the exact current private-file receipt after composing and immediately before release.
   if(!alive.current||!await authorize()||!alive.current)return;
   const local=URL.createObjectURL(blob),link=document.createElement('a');link.href=local;link.download='inspection-proof-local-annotated-copy.png';try{link.click();}finally{setTimeout(()=>URL.revokeObjectURL(local),1000);}
   if(alive.current)setMessage('Local marked copy downloaded. Original evidence and server records remain unchanged.');
  }catch(e){if(alive.current)setMessage(e instanceof Error?e.message:'Local annotation could not be prepared.');}
  finally{if(canvas){canvas.width=0;canvas.height=0;}working.current=false;if(alive.current)setBusy(false);}
 }
 return <div style={stack}>
  <div style={{position:'relative',width:'100%',maxWidth:Math.max(1,Math.min(720,640*ratio)),alignSelf:'start'}}>
   <img ref={image} src={url} alt="Verified submitted private repair image" onLoad={e=>{const img=e.currentTarget;setRatio(img.naturalWidth/img.naturalHeight);setLoaded(true);}} onError={onImageError} onPointerDown={select} style={{display:'block',width:'100%',height:'auto',cursor:open?'crosshair':'auto'}}/>
   {open&&marks.map((m,i)=><span key={i} aria-hidden="true" style={{position:'absolute',left:m.x+'%',top:m.y+'%',transform:'translate(-50%,-50%)',display:'grid',placeItems:'center',width:26,height:26,borderRadius:'50%',border:'2px solid white',background:'#b91c1c',color:'white',pointerEvents:'none'}}>{i+1}</span>)}
   {open&&note.trim()&&<span aria-hidden="true" style={{position:'absolute',left:x+'%',top:y+'%',transform:'translate(-50%,-50%)',border:'2px dashed white',width:24,height:24,borderRadius:'50%',pointerEvents:'none'}}/>}
  </div>
  <button type="button" style={buttonStyles.secondary} disabled={!loaded||busy} aria-expanded={open} onClick={()=>{if(open)clear();setOpen(v=>!v);}}>{open?'Close and discard markup':'Mark up this reviewed image'}</button>
  {open&&<section aria-label="Private local image annotation" style={stack}>
   <p>Tap the image or set position using percentages. Numbered observations are local only and expire with this attended review. Export produces a visibly labeled copy; it is not original evidence or an official decision.</p>
   <div style={{display:'flex',flexWrap:'wrap',gap:8}}><label>Marker horizontal position (%)<input style={field} type="number" min={0} max={100} value={x} disabled={busy} onChange={e=>setX(clamp(Number(e.target.value)))}/></label><label>Marker vertical position (%)<input style={field} type="number" min={0} max={100} value={y} disabled={busy} onChange={e=>setY(clamp(Number(e.target.value)))}/></label></div>
   <label>Actual marker observation<textarea style={{...field,minHeight:65}} maxLength={110} value={note} disabled={busy||marks.length>=8} onChange={e=>setNote(e.target.value)}/></label>
   <button type="button" style={buttonStyles.primary} disabled={busy||!note.trim()||marks.length>=8} onClick={add}>Add numbered observation</button>
   {marks.length>0&&<><ol>{marks.map((m,i)=><li key={i}>{m.note} <button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>setMarks(old=>old.filter((_,j)=>i!==j))}>Remove marker {i+1}</button></li>)}</ol>
    <button type="button" style={buttonStyles.secondary} disabled={busy} onClick={clear}>Clear markers</button><button type="button" style={buttonStyles.primary} disabled={busy} onClick={()=>void download()}>Download local annotated copy</button></>}
   {message&&<p role="status">{message}</p>}
  </section>}
 </div>;
}
