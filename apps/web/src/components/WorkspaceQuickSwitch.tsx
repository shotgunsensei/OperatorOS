'use client';

import {useEffect,useRef,useState} from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {ArrowRight,Grid2X2,Search,X} from 'lucide-react';
import {useAuth} from './AuthProvider';
import {useTenant} from './TenantProvider';
import AppLogo from './AppLogo';
import ModuleLaunchLink from './ModuleLaunchLink';
import {getActiveTenantId,modulesApi} from '@/lib/auth';
import {COMMAND_CENTER_MODULES} from '@/lib/operatoros-registry';
import {readWorkspaceRecents,saveWorkspaceRecents} from '@/lib/workspace-recents';
import styles from './OperatorOSChrome.module.css';

const industry:Record<string,string>={'church-ops':'Church Ops',consignment:'Consignment','permit-warranty':'Permit & Warranty','food-truck-ops':'Food Truck Ops','hoa-property-management':'HOA & Small Property','pet-service-manager':'Pet Service Manager'};
type Entry={slug:string;name:string;category:string;moduleId?:string;href?:string};
type Access={module:{slug:string;status:string};unlocked:boolean;cta:string};
export function quickSwitchEntries(rows:readonly Access[]):Entry[]{
 const eligible=new Set(rows.filter(r=>r.unlocked===true&&r.cta==='open'&&['live','beta'].includes(r.module.status)).map(r=>r.module.slug));
 return [...COMMAND_CENTER_MODULES.filter(m=>m.status==='active'&&eligible.has(m.slug)&&!Object.prototype.hasOwnProperty.call(industry,m.slug)).map(m=>({slug:m.slug,name:m.name,category:m.category,moduleId:m.id})),
 ...Object.entries(industry).filter(([slug])=>eligible.has(slug)).map(([slug,name])=>({slug,name,category:'Industry apps',href:'/app/apps/'+slug}))].sort((a,b)=>a.name.localeCompare(b.name));
}
export default function WorkspaceQuickSwitch({compact,onHome}:{compact:boolean;onHome:()=>void}){
 const {user,captureIdentity}=useAuth();const {activeTenant,loading:tenantLoading}=useTenant();const tenantId=activeTenant?.id;
 const [open,setOpen]=useState(false),[query,setQuery]=useState(''),[refresh,setRefresh]=useState(0);
 const [state,setState]=useState<{owns:()=>boolean;phase:'loading'|'error'|'ready';entries:Entry[]}|null>(null);
 const scope=useRef({user,tenantId});if(scope.current.user!==user||scope.current.tenantId!==tenantId)scope.current={user,tenantId};
 const openedScope=useRef<typeof scope.current|null>(null);
 useEffect(()=>{openedScope.current=null;setOpen(false);setQuery('');setState(null);},[user,tenantId]);
 useEffect(()=>{if(!open||openedScope.current!==scope.current||!user?.id||!tenantId||tenantLoading)return;
  const expected=scope.current,identity=captureIdentity(user);let active=true;const owns=()=>active&&scope.current===expected&&identity()&&getActiveTenantId()===tenantId;
  if(!owns())return;setState({owns,phase:'loading',entries:[]});
  void modulesApi.list().then(data=>{if(owns())setState({owns,phase:'ready',entries:quickSwitchEntries(data.modules)});}).catch(()=>{if(owns())setState({owns,phase:'error',entries:[]});});
  return()=>{active=false;};
 },[open,user,tenantId,tenantLoading,captureIdentity,refresh]);
 const current=state?.owns()?state:null;
 const entries=current?.phase==='ready'?current.entries.filter(e=>`${e.name} ${e.slug} ${e.category}`.toLowerCase().includes(query.trim().toLowerCase())):[];
 function record(e:Entry,event:React.MouseEvent<HTMLAnchorElement>){if(!current?.owns()||!user?.id||!tenantId||!current.entries.some(item=>item.slug===e.slug)){event.preventDefault();return;}
  const scopeKey=JSON.stringify([user.id,tenantId]);saveWorkspaceRecents(window.localStorage,scopeKey,[e.slug,...readWorkspaceRecents(window.localStorage,scopeKey)]);
 }
 function changeOpen(next:boolean){openedScope.current=next?scope.current:null;setOpen(next);setQuery('');if(!next)setState(null);}
 return <Dialog.Root open={open&&openedScope.current===scope.current} onOpenChange={changeOpen}>
  <Dialog.Trigger asChild><button type="button" aria-label="Switch OperatorOS tool" title="Switch module" className={styles.quickTrigger}><Grid2X2 size={16} aria-hidden="true"/>{!compact&&'Switch module'}</button></Dialog.Trigger>
  <Dialog.Portal><Dialog.Overlay className={styles.quickOverlay}/><Dialog.Content className={styles.quickDialog}>
   <header className={styles.quickHeader} style={{backgroundImage: "linear-gradient(90deg,#111b2cf5,#111b2cbf 65%,#111b2c70),url('/app-brand/operatoros-hero.webp')"}}><AppLogo slug="operatoros" name="OperatorOS" size={42}/><div><Dialog.Title>Switch workspace app</Dialog.Title><Dialog.Description>{activeTenant?.name??'No organization selected'} · Current tool access</Dialog.Description></div><Dialog.Close asChild><button type="button" className={styles.quickClose} aria-label="Close app switcher"><X size={21}/></button></Dialog.Close></header>
   <label className={styles.quickSearch}><Search size={18} aria-hidden="true"/><input autoFocus type="search" aria-label="Find an available app" placeholder="Search available apps" value={query} onChange={e=>setQuery(e.target.value)}/></label>
   <div className={styles.quickResults} aria-live="polite">
    {!tenantId||tenantLoading?<p>Select an organization to see its current apps.</p>:!current||current.phase==='loading'?<p>Loading current tool access…</p>:current.phase==='error'?<div><p>Unable to verify tool access. No apps are shown.</p><button type="button" onClick={()=>setRefresh(v=>v+1)}>Retry current access</button></div>:entries.length===0?<p>{query?'No available apps match this search.':'No available apps in this organization.'}</p>:entries.map(e=><ModuleLaunchLink key={e.slug} moduleId={e.moduleId} href={e.href} className={styles.quickEntry} aria-label={'Open '+e.name} onLaunch={event=>record(e,event)}><AppLogo slug={e.slug} name={e.name} size={36}/><span><strong>{e.name}</strong><small>{e.category}</small></span><ArrowRight size={18} aria-hidden="true"/></ModuleLaunchLink>)}
   </div><footer><button type="button" onClick={()=>{changeOpen(false);onHome();}}>Open full Launchpad</button><span>Apps open normally with your current account and organization.</span></footer>
  </Dialog.Content></Dialog.Portal>
 </Dialog.Root>;
}
