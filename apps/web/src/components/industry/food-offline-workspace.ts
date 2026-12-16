// Online-to-launcher handoff carries only scoped identifiers, never a
// credential or authorization. It is tab-local and expires quickly.
export const offlineRegisterLauncherPath='/food-register-offline/index.html';
const workspace='/app/apps/food-truck-ops';
const origin='https://app.operatoros.net';
const slot='operatoros-offline-drawer-handoff-v1';
const lifetime=5*60*1000;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
type Setup={tenant:string;actor:string;drawer:string;menu:string;station:string};
type Staged=Setup & {grantId:string;at:number};

function parseSetup(value:unknown):Setup {
  if(!value||typeof value!=='object')throw new Error('OFFLINE_SETUP_UNCONFIRMED');
  const {tenant,actor,drawer,menu,station}=value as Record<keyof Setup,unknown>;
  const setup={tenant,actor,drawer,menu,station};
  if(!Object.values(setup).every(id=>typeof id==='string'&&uuid.test(id)))
    throw new Error('OFFLINE_SETUP_UNCONFIRMED');
  return setup as Setup;
}

export async function readWorkspaceOfflineSetup(tenant:string,drawer:string,signal?:AbortSignal) {
  if(!isSecureContext||location.href!==origin+workspace||!uuid.test(tenant)||!uuid.test(drawer))
    throw new Error('OFFLINE_WORKSPACE_REQUIRED');
  const endpoint='/api/modules/food-truck-ops/register/drawers/'+drawer+'/offline/setup';
  const response=await fetch(endpoint,{credentials:'same-origin',redirect:'error',cache:'no-store',
    referrerPolicy:'no-referrer',headers:{'X-Tenant-Id':tenant},signal});
  if(response.status!==200||response.redirected||response.url!==origin+endpoint||
    !/\bno-store\b/i.test(response.headers.get('cache-control')??'')||
    !/^application\/json(?:;|$)/i.test(response.headers.get('content-type')??''))
    throw new Error('OFFLINE_SETUP_UNCONFIRMED');
  const setup=parseSetup(await response.json());
  if(tenant!==setup.tenant||drawer!==setup.drawer)throw new Error('OFFLINE_SETUP_UNCONFIRMED');
  return setup;
}

export async function stageWorkspaceOfflineSetup(tenant:string,drawer:string,signal?:AbortSignal) {
  const setup=await readWorkspaceOfflineSetup(tenant,drawer,signal);
  const staged={...setup,grantId:crypto.randomUUID(),at:Date.now()};
  sessionStorage.setItem(slot,JSON.stringify(staged));
  return {path:offlineRegisterLauncherPath};
}

export function readStagedOfflineSetup():Staged {
  if(!isSecureContext||location.href!==origin+offlineRegisterLauncherPath)
    throw new Error('OFFLINE_LAUNCHER_REQUIRED');
  const item=sessionStorage.getItem(slot);
  if(!item)throw new Error('OFFLINE_SETUP_MISSING');
  const value=JSON.parse(item) as Staged;
  const setup=parseSetup(value);
  if(!uuid.test(value.grantId)||!Number.isSafeInteger(value.at)||value.at>Date.now()||Date.now()-value.at>=lifetime)
    throw new Error('OFFLINE_SETUP_EXPIRED');
  return {...setup,grantId:value.grantId,at:value.at};
}

export function clearStagedOfflineSetup(expectedGrant:string) {
  if(!isSecureContext||location.href!==origin+offlineRegisterLauncherPath)return;
  const item=sessionStorage.getItem(slot);
  if(item&&(JSON.parse(item) as Partial<Staged>).grantId===expectedGrant)sessionStorage.removeItem(slot);
}
