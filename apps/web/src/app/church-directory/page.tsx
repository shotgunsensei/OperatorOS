'use client';
import {useEffect,useState} from 'react';
import Link from 'next/link';
type Entry={id:string;title:string;category:'free-event'|'small-group';date?:string};
function valid(e:Entry){return !!e&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(e.id)&&typeof e.title==='string'&&e.title.length<=80&&['free-event','small-group'].includes(e.category)&&
 (e.category==='free-event'?typeof e.date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(e.date):e.date===undefined);}
export default function ChurchDirectory(){
 const [data,setData]=useState<Entry[]|null>(null),[notice,setNotice]=useState('Checking for reviewed listings.');
 useEffect(()=>{let c:AbortController|null=null;const load=async()=>{if(document.visibilityState!=='visible')return;c?.abort();const r=new AbortController();c=r;setData(null);
  try{const p=await fetch('/api/modules/church-ops/industry-operations/public-directory/list',{credentials:'omit',cache:'no-store',redirect:'error',signal:r.signal});
   if(!p.ok||!p.headers.get('cache-control')?.includes('no-store'))throw Error();const result=await p.json();
   if(!Array.isArray(result.entries)||result.entries.length>100||!result.entries.every(valid)||r.signal.aborted)throw Error();
   setData(result.entries);setNotice(result.entries.length?'':'No current approved listings.');
  }catch{if(!r.signal.aborted){setData(null);setNotice('No current public directory is available.');}}};
 const hide=()=>{if(document.visibilityState==='visible')void load();else{c?.abort();setData(null);}};
 void load();const timer=window.setInterval(()=>void load(),60_000);document.addEventListener('visibilitychange',hide);
 return()=>{c?.abort();window.clearInterval(timer);document.removeEventListener('visibilitychange',hide);};},[]);
 return <main style={{maxWidth:760,margin:'auto',padding:'clamp(16px,5vw,40px)'}}>
  <header style={{padding:24,borderRadius:18,background:'linear-gradient(90deg,#2c1c4d,#52377c)',color:'#fff'}}><small>CHURCH OPS / DIRECTORY</small><h1>Explore reviewed community activities</h1><p>These are independently reviewed listings, not permission to attend or registration confirmation.</p></header>
  {notice&&<p role="status">{notice}</p>}{data&&<section style={{display:'grid',gap:12,marginBlock:18}}>{data.map(e=><article key={e.id} style={{padding:18,border:'1px solid currentColor',borderRadius:12}}>
   <small>{e.category==='free-event'?'Free event':'Small group'}</small><h2>{e.title}</h2>{e.date&&<p>Scheduled date: {e.date}</p>}
   <p>Existing eligible organization members must sign in to request a place or join. A public listing does not reserve a seat.</p>
   <Link href={e.category==='free-event'?'/church-events':'/church-small-groups/join'}>Continue to signed-in requests</Link>
  </article>)}</section>}
 </main>;
}
