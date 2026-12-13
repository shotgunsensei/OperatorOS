// Disposable-pilot launcher bridge. The static shell doesn't mount cash controls yet.
import { withOfflineCashJournal } from './food-offline-journal.js';

type Scope=Parameters<typeof withOfflineCashJournal>[0];
type Journal=Parameters<Parameters<typeof withOfflineCashJournal>[1]>[0];
type Sale=Parameters<Journal['record']>[0];
type Grant=Parameters<Journal['confirm']>[0];
type Receipt=Parameters<Journal['confirmReceipt']>[0];
const path='/food-register-offline/index.html';
const worker='/food-register-offline/sw.js';
const version='1';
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

export function prepareOfflineRegister(scope:Scope,menu:string,station:string,grantId:string) {
  return withOfflineCashJournal(scope,async journal=>{
    if(!await verifyOfflineRegisterShell())throw new Error('OFFLINE_SHELL_NOT_READY');
    const request=await journal.prepare(menu,grantId,station);
    await journal.confirm(await pilotPut<Grant>(scope,'enrollment',JSON.stringify(request)));
    return journal.readMenu();
  });
}

export function beginOfflineRegisterHandoff(scope:Scope,sale:Sale) {
  return withOfflineCashJournal(scope,async journal=>{
    if(!await verifyOfflineRegisterShell())throw new Error('OFFLINE_SHELL_NOT_READY');
    return journal.beginHandoff(sale);
  });
}

// The cashier must confirm money changed hands. A pending marker proves neither paid nor unpaid.
export function recordReceivedOfflineCash(scope:Scope,sale:Sale) {
  if(!isLauncher())return Promise.reject(new Error('OFFLINE_LAUNCHER_REQUIRED'));
  return withOfflineCashJournal(scope,journal=>journal.record(sale));
}

export function inspectOfflineRegister(scope:Scope) {
  if(!isLauncher())return Promise.reject(new Error('OFFLINE_LAUNCHER_REQUIRED'));
  return withOfflineCashJournal(scope,journal=>journal.inspect());
}

// No background sync. Freeze the confirmed order list before beginning a request.
export function syncOfflineRegister(scope:Scope,confirmedOrderIds:readonly string[]) {
  if(!isLauncher())return Promise.reject(new Error('OFFLINE_LAUNCHER_REQUIRED'));
  return withOfflineCashJournal(scope,async journal=>{
    const serialized=await journal.seal(confirmedOrderIds);
    const receipt=await pilotPut<Receipt>(scope,'cash',serialized);
    await journal.confirmReceipt(receipt);
    return receipt;
  });
}
