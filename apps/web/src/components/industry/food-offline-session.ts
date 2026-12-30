// Disposable-pilot launcher bridge. The static shell doesn't mount cash controls yet.
import { withOfflineCashJournal } from './food-offline-journal.js';
import { sameOfflineSelection, withOfflineSelection, type OfflineSelection } from './food-offline-selection.js';
import { clearStagedOfflineSetup, offlineRegisterLauncherPath, readStagedOfflineSetup } from './food-offline-workspace.js';

type Scope=Parameters<typeof withOfflineCashJournal>[0];
type Journal=Parameters<Parameters<typeof withOfflineCashJournal>[1]>[0];
type Sale=Parameters<Journal['record']>[0];
type Grant=Parameters<Journal['confirm']>[0];
type Receipt=Parameters<Journal['confirmReceipt']>[0];
const path=offlineRegisterLauncherPath;
const worker='/food-register-offline/sw.js';
const version='7';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

function isLauncher() {
  return isSecureContext&&location.href==='https://app.operatoros.net'+path;
}

export async function verifyOfflineRegisterShell():Promise<boolean> {
  if(!isLauncher())return false;
  const controller=navigator.serviceWorker?.controller;
  if(!controller||controller.scriptURL!==location.origin+worker)return false;
  return new Promise(resolve=>{
    const messages=new MessageChannel();
    const finish=(verified:boolean)=>{
      clearTimeout(timeout);
      messages.port1.close();
      resolve(verified&&navigator.serviceWorker.controller===controller);
    };
    const timeout=setTimeout(()=>finish(false),3000);
    messages.port1.onmessage=({data})=>finish(data?.version===version&&data?.verified===true);
    try {controller.postMessage({type:'verify-food-register-shell',version},[messages.port2]);}
    catch {finish(false);}
  });
}

async function pilotPut<T>(scope:Scope,operation:'enrollment'|'cash',body:string):Promise<T> {
  if(!isLauncher()||![scope.tenant,scope.actor,scope.drawer].every(id=>uuid.test(id)))
    throw new Error('OFFLINE_LAUNCHER_REQUIRED');
  const endpoint='/api/modules/food-truck-ops/register/drawers/'+scope.drawer+'/offline/'+operation;
  const response=await fetch(endpoint,{method:'PUT',credentials:'same-origin',
    redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',
    headers:{'Content-Type':'application/json','X-Tenant-Id':scope.tenant},body});
  if(response.status!==200||response.redirected||response.url!==location.origin+endpoint||
    !/\bno-store\b/i.test(response.headers.get('cache-control')??'')||
    !/^application\/json(?:;|$)/i.test(response.headers.get('content-type')??''))
    throw new Error('OFFLINE_REQUEST_UNCONFIRMED');
  return await response.json() as T;
}

function launcherOnly<T>(task:()=>Promise<T>):Promise<T> {
  return isLauncher()?task():Promise.reject(new Error('OFFLINE_LAUNCHER_REQUIRED'));
}

function requireSelection(selection:OfflineSelection|null,scope:Scope) {
  if(!selection||selection.tenant!==scope.tenant||selection.actor!==scope.actor||selection.drawer!==scope.drawer)
    throw new Error('OFFLINE_DRAWER_NOT_SELECTED');
  if(selection.state!=='linked')throw new Error('OFFLINE_ENROLLMENT_UNCONFIRMED');
}

export function inspectOfflineSelection() {
  return launcherOnly(()=>withOfflineSelection(async current=>current));
}

export function prepareOfflineRegister(input:Scope,menu:string,station:string,grantId:string) {
  const {tenant,actor,drawer}=input;
  const wanted:OfflineSelection={tenant,actor,drawer,menu,station,grantId,state:'linking'};
  if(![tenant,actor,drawer,menu,station,grantId].every(id=>uuid.test(id)))
    return Promise.reject(new Error('OFFLINE_SELECTION_INVALID'));
  return launcherOnly(()=>withOfflineSelection(async (current,save)=>{
    if(current&&!sameOfflineSelection(current,wanted))throw new Error('OFFLINE_DRAWER_ALREADY_SELECTED');
    if(!await verifyOfflineRegisterShell())throw new Error('OFFLINE_SHELL_NOT_READY');
    // If the server response is lost or the tab closes, the original scope
    // remains selected with the original grant, and no cash admission.
    if(!current)await save(wanted);
    return withOfflineCashJournal({tenant,actor,drawer},async journal=>{
      const request=await journal.prepare(menu,grantId,station);
      await journal.confirm(await pilotPut<Grant>(wanted,'enrollment',JSON.stringify(request)));
      const pinned=await journal.readMenu();
      if(current?.state!=='linked')await save({...wanted,state:'linked'});
      return pinned;
    });
  }));
}

// Always finish the already selected enrollment first; a new tab or
// expired handoff cannot replace a drawer which may be held on the server.
export async function prepareStagedOfflineRegister() {
  const existing=await inspectOfflineSelection();
  if(existing){
    if(existing.state!=='linking')throw new Error('OFFLINE_DRAWER_ALREADY_SELECTED');
    const ready=await prepareOfflineRegister(existing,existing.menu,existing.station,existing.grantId);
    clearStagedOfflineSetup(existing.grantId);
    return ready;
  }
  const staged=readStagedOfflineSetup();
  const ready=await prepareOfflineRegister(staged,staged.menu,staged.station,staged.grantId);
  clearStagedOfflineSetup(staged.grantId);
  return ready;
}

function useSelected<T>(input:Scope,task:(journal:Journal)=>Promise<T>):Promise<T> {
  const scope={tenant:input.tenant,actor:input.actor,drawer:input.drawer};
  return launcherOnly(()=>withOfflineSelection(async current=>{
    requireSelection(current,scope);
    return withOfflineCashJournal(scope,task);
  }));
}

export function beginOfflineRegisterHandoff(scope:Scope,sale:Sale,expectedDraftRevision?:number) {
  return useSelected(scope,async journal=>{
    if(!await verifyOfflineRegisterShell())throw new Error('OFFLINE_SHELL_NOT_READY');
    return journal.beginHandoff(sale,expectedDraftRevision);
  });
}

// The cashier must confirm money changed hands. A pending marker proves neither paid nor unpaid.
export function recordReceivedOfflineCash(scope:Scope,sale:Sale) {
  return useSelected(scope,journal=>journal.record(sale));
}

export function readOfflineRegisterDesk(scope:Scope) {
  return useSelected(scope,async journal=>({
    journal:await journal.inspect(), menu:await journal.readMenu(), recovery:await journal.readRecovery(), draft:await journal.readDraft(),
  }));
}

export function replaceOfflineRegisterDraft(scope:Scope,expectedRevision:number,lines:Parameters<Journal['replaceDraft']>[1]) {
  return useSelected(scope,async journal=>{if(!await verifyOfflineRegisterShell())throw new Error('OFFLINE_SHELL_NOT_READY');return journal.replaceDraft(expectedRevision,lines);});
}

export function quoteOfflineRegisterSale(scope:Scope,input:Parameters<Journal['quote']>[0]) {
  return useSelected(scope,journal=>journal.quote(input));
}

export function inspectOfflineRegister(scope:Scope) {
  return useSelected(scope,journal=>journal.inspect());
}

// No background sync. Freeze the confirmed order list before beginning a request.
export function syncOfflineRegister(input:Scope,confirmedOrderIds:readonly string[]) {
  const scope={tenant:input.tenant,actor:input.actor,drawer:input.drawer};
  const ids=[...confirmedOrderIds];
  return useSelected(scope,async journal=>{
    const serialized=await journal.seal(ids);
    const receipt=await pilotPut<Receipt>(scope,'cash',serialized);
    await journal.confirmReceipt(receipt);
    return receipt;
  });
}

// Forget only the locator, never the journal or receipt. An unresolved
// selection is kept for attended recovery rather than treating it as empty.
export function releaseSettledOfflineSelection(input:Scope) {
  const scope={tenant:input.tenant,actor:input.actor,drawer:input.drawer};
  return launcherOnly(()=>withOfflineSelection(async (current,save)=>{
    requireSelection(current,scope);
    return withOfflineCashJournal(scope,async journal=>{
      if((await journal.inspect()).state!=='settled')throw new Error('OFFLINE_SETTLEMENT_REQUIRED');
      await save(null);
    });
  }));
}
