'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,space} from '@/lib/design-tokens';
import {encryptPrivateCorrectionDraft,decryptPrivateCorrectionDraft} from './construction-private-draft-vault';
import type {PrivateFileDraft} from './construction-correction-private-file';
export function ConstructionPrivateDraftVault({tenantId,correctionId,version,draft,canRestore,disabled,onRestore}:{tenantId:string;correctionId:string;version:number;draft?:PrivateFileDraft;canRestore:boolean;disabled:boolean;onRestore:(draft:PrivateFileDraft)=>boolean}){
 const {user,captureIdentity}=useAuth(),key=JSON.stringify([tenantId,user?.id,correctionId,version]),current=useRef(key);current.current=key;const draftId=useRef(draft?.requestId),restoreCurrent=useRef(canRestore),restoreCallback=useRef(onRestore);draftId.current=draft?.requestId;restoreCurrent.current=canRestore;restoreCallback.current=onRestore;
 const alive=useRef(0),running=useRef(false),pass=useRef<HTMLInputElement>(null),file=useRef<HTMLInputElement>(null);
 const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState('');
 useEffect(()=>{alive.current++;setOpen(false);setBusy(false);setMessage('');setError('');return()=>{alive.current++;if(pass.current)pass.current.value='';if(file.current)file.current.value='';};},[key,disabled]);
 async function operate(mode:'save'|'restore'){
  if(disabled||running.current||!user||getActiveTenantId()!==tenantId||mode==='save'&&!draft||mode==='restore'&&!canRestore)return;
  const secret=pass.current?.value??'',chosen=file.current?.files?.[0];if(pass.current)pass.current.value='';if(file.current)file.current.value='';
  if(secret.length<12||secret.length>256||mode==='restore'&&!chosen){setError('Choose the encrypted draft if restoring and enter its separate 12-character or longer passphrase.');return;}
  const scope={tenantId,actorId:user.id,correctionId,version},n=++alive.current,identity=captureIdentity(user),owns=()=>alive.current===n&&current.current===key&&identity()&&getActiveTenantId()===tenantId&&(mode==='save'?draftId.current===draft?.requestId:restoreCurrent.current);
  running.current=true;setBusy(true);setMessage('');setError('');
  try{
   if(mode==='save'){
    const encrypted=await encryptPrivateCorrectionDraft(draft!,scope,secret);if(!owns())return;
    const url=URL.createObjectURL(encrypted),link=document.createElement('a');link.href=url;link.download='private-repair-draft.enc.json';try{link.click();}finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}
    setMessage('Encrypted original draft saved locally. No file was uploaded.');
   }else{
    const restored=await decryptPrivateCorrectionDraft(chosen!,scope,secret);if(!owns())return;
    if(!restoreCallback.current(restored))throw Error('The current correction draft changed. No draft was restored.');setMessage('Exact original draft restored locally. Choose Upload selected file privately when connected.');
   }
  }catch(e){if(owns())setError(e instanceof Error?e.message:'Encrypted draft could not be verified.');}
  finally{running.current=false;if(alive.current===n&&current.current===key)setBusy(false);}
 }
 if(!user||getActiveTenantId()!==tenantId||(!draft&&!canRestore))return null;
 return <section aria-label="Encrypted offline repair draft" style={{display:'grid',gap:space.sm,minWidth:0,border:'1px solid currentColor',borderRadius:8,padding:space.sm,overflowWrap:'anywhere'}}>
  <button type="button" style={buttonStyles.secondary} disabled={disabled||busy} aria-expanded={open} onClick={()=>{setOpen(v=>!v);setMessage('');setError('');}}>{open?'Close encrypted draft controls':'Keep or recover an encrypted offline draft'}</button>
  {open&&<><p>Save the exact original bytes and upload request in a passphrase-encrypted local package. Restore only to this same signed-in account and correction revision within seven days. Keep the package and passphrase private; delete the package when no longer needed. Nothing uploads automatically.</p>
   <label>Separate draft passphrase<input ref={pass} aria-label="Separate draft passphrase" type="password" autoComplete="off" minLength={12} maxLength={256} disabled={busy||disabled} style={{display:'block',width:'100%',boxSizing:'border-box',minHeight:44}}/></label>
   {draft&&<button type="button" style={buttonStyles.primary} disabled={busy||disabled} onClick={()=>void operate('save')}>Save encrypted original draft</button>}
   {canRestore&&!draft&&<><label>Choose encrypted private draft<input ref={file} aria-label="Choose encrypted private draft" type="file" accept=".json,application/json" disabled={busy||disabled} style={{display:'block',width:'100%',minHeight:44}}/></label><button type="button" style={buttonStyles.primary} disabled={busy||disabled} onClick={()=>void operate('restore')}>Restore exact encrypted draft</button></>}
   {message&&<p role="status">{message}</p>}{error&&<p role="alert">{error}</p>}
  </>}
 </section>;
}
